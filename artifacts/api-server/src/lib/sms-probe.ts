/**
 * 운영 SMS 전달(webhook) 경로의 생사(health)를 직접 확인하는 프로브.
 *
 * 운영 sms_devices 테이블에 등록된 한 기기의 secret으로 서명한 요청을 실제
 * 운영 webhook 엔드포인트에 보내고, 다음을 확인한다.
 *
 *  - 유효한 서명 → HTTP 200 (DNS/라우팅/TLS/route/DB/HMAC 전 구간이 살아있음)
 *  - 잘못된 서명 → HTTP 401 (검증 로직이 실제로 거부함)
 *
 * 둘 다 기대대로면 ok=true. 하나라도 어긋나면 ok=false 와 그 이유(detail)를
 * 반환한다. 이 모듈은 순수 HTTP + crypto만 사용하며 DB에 직접 접근하지 않는다.
 * (서버 쪽 webhook 핸들러가 DB 조회/검증을 수행한다.)
 *
 * 이 함수는 두 곳에서 공유된다.
 *  1. `sms-probe-scheduler` — 운영 서버 안에서 주기적으로 실행
 *  2. `scripts/verify-sms-forwarding.ts` (step 5) — 수동/CI 점검
 */
import crypto from "node:crypto";

export const DEFAULT_PROD_WEBHOOK_URL = "https://api.verify.me.kr/api/v1/sms/webhook";

export interface SmsProbeOptions {
  deviceId?: string;
  deviceSecret?: string;
  webhookUrl?: string;
  /** 네트워크 타임아웃(ms). 기본 10초. */
  timeoutMs?: number;
}

export interface SmsProbeResult {
  /** PROD_DEVICE_ID + PROD_DEVICE_SECRET 가 설정돼 있어 프로브를 실제로 수행했는지 */
  configured: boolean;
  /** 프로브 전체 통과 여부 (미설정 시 false) */
  ok: boolean;
  /** 사람이 읽을 수 있는 결과 설명 */
  detail: string;
  /** 유효-서명 요청 왕복 지연(ms). 측정 불가 시 null */
  latencyMs: number | null;
}

function resolveConfig(opts: SmsProbeOptions) {
  const deviceId = opts.deviceId ?? process.env["PROD_DEVICE_ID"] ?? "";
  const deviceSecret = opts.deviceSecret ?? process.env["PROD_DEVICE_SECRET"] ?? "";
  const webhookUrl =
    opts.webhookUrl ?? process.env["PROD_WEBHOOK_URL"] ?? DEFAULT_PROD_WEBHOOK_URL;
  const timeoutMs = opts.timeoutMs ?? 10_000;
  return { deviceId, deviceSecret, webhookUrl, timeoutMs };
}

function sign(secret: string, body: string): string {
  return "sha256=" + crypto.createHmac("sha256", secret).update(body).digest("hex");
}

async function postSigned(
  url: string,
  signature: string,
  deviceId: string,
  body: string,
  timeoutMs: number,
): Promise<number> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Signature": signature,
        "X-Device-Id": deviceId,
      },
      body,
      signal: controller.signal,
    });
    return res.status;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * 운영 webhook 프로브 1회 실행.
 *
 * 자격증명이 없으면 configured=false 로 즉시 반환한다(예외를 던지지 않음).
 * 네트워크 오류는 ok=false + detail 로 변환해 반환한다.
 */
export async function runSmsForwardingProbe(
  opts: SmsProbeOptions = {},
): Promise<SmsProbeResult> {
  const { deviceId, deviceSecret, webhookUrl, timeoutMs } = resolveConfig(opts);

  if (!deviceId || !deviceSecret) {
    return {
      configured: false,
      ok: false,
      detail:
        "PROD_DEVICE_ID / PROD_DEVICE_SECRET 미설정 — 프로브 건너뜀. " +
        "admin 콘솔에서 점검 전용 기기를 등록하고 두 값을 환경변수로 설정하세요.",
      latencyMs: null,
    };
  }

  // 1) 유효한 서명 → 200 기대 (매칭되는 OTP 세션이 없어도 인증만 통과하면 200)
  const goodBody = JSON.stringify({
    from: "01000000000",
    body: "[sms-probe] health check — no matching session",
    receivedAt: Date.now(),
  });
  const goodSig = sign(deviceSecret, goodBody);

  let okStatus: number;
  const startedAt = Date.now();
  try {
    okStatus = await postSigned(webhookUrl, goodSig, deviceId, goodBody, timeoutMs);
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    return {
      configured: true,
      ok: false,
      detail: `운영 webhook 도달 불가 (${webhookUrl}): ${msg}`,
      latencyMs: null,
    };
  }
  const latencyMs = Date.now() - startedAt;

  if (okStatus === 401) {
    return {
      configured: true,
      ok: false,
      detail:
        `유효 서명인데 HTTP 401 — 운영 DB에 PROD_DEVICE_ID(${deviceId})의 활성 기기가 ` +
        `없거나 secret이 일치하지 않습니다. 기기가 폐기되었는지 확인하세요.`,
      latencyMs,
    };
  }
  if (okStatus !== 200) {
    return {
      configured: true,
      ok: false,
      detail: `유효 서명에 대해 예상치 못한 HTTP ${okStatus} (200 기대) — webhook URL=${webhookUrl}`,
      latencyMs,
    };
  }

  // 2) 잘못된 서명 → 401 기대 (검증 로직이 실제로 거부하는지)
  const badBody = JSON.stringify({
    from: "01000000000",
    body: "[sms-probe] bad-signature check",
    receivedAt: Date.now(),
  });
  let badStatus: number;
  try {
    badStatus = await postSigned(
      webhookUrl,
      "sha256=" + "0".repeat(64),
      deviceId,
      badBody,
      timeoutMs,
    );
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    return {
      configured: true,
      ok: false,
      detail: `잘못된-서명 프로브 요청 실패: ${msg}`,
      latencyMs,
    };
  }

  if (badStatus !== 401) {
    return {
      configured: true,
      ok: false,
      detail: `잘못된 서명에 대해 HTTP ${badStatus} (401 기대) — 검증 로직 이상 가능성`,
      latencyMs,
    };
  }

  return {
    configured: true,
    ok: true,
    detail: `정상 — 유효 서명 200, 잘못된 서명 401 (지연 ${latencyMs}ms)`,
    latencyMs,
  };
}
