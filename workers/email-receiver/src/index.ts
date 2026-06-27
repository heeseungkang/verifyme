/**
 * Cloudflare Email Worker — Verifyme.kr 이메일 본인인증
 *
 * 인증 흐름:
 *  1. 발신 주소(from) → 전화번호·통신사 추출
 *  2. 수신 주소(to)   → 세션코드 추출 (예: "9542@verime.kr" → "9542")
 *  3. 이메일 본문     → 본문 코드 추출 (사용자가 문자 내용에 입력한 코드)
 *  4. HMAC-SHA256 서명 후 백엔드 /api/v1/email/inbound 로 전달
 *
 * 환경변수:
 *   BACKEND_URL    — 백엔드 서버 URL (예: https://api.verifyme.kr)
 *   INBOUND_SECRET — 서버의 EMAIL_INBOUND_SECRET 과 동일한 값
 */

export interface Env {
  BACKEND_URL: string;
  INBOUND_SECRET: string;
}

// ---------------------------------------------------------------------------
// 통신사 이메일 도메인 화이트리스트
// ---------------------------------------------------------------------------
const CARRIER_EMAIL_DOMAINS: Record<string, string> = {
  "7.co.kr":                 "skt",
  "vmms.nate.com":           "skt",
  "sktmlms.co.kr":           "skt",
  "freemms.co.kr":           "skt_mvno",
  "mmsmail.uplus.co.kr":     "lgu",
  "mmsmailnxxx.uplus.co.kr": "lgu",
  "ktfmms.magicn.com":       "kt",
  "lge.co.kr":               "kt_mvno",
};

function detectCarrier(emailAddress: string): string | null {
  const domain = emailAddress.split("@")[1]?.toLowerCase() ?? "";
  return CARRIER_EMAIL_DOMAINS[domain] ?? null;
}

function extractPhone(emailAddress: string): string | null {
  const local = emailAddress.split("@")[0] ?? "";
  const normalized = local
    .replace(/[^0-9+]/g, "")
    .replace(/^\+82/, "0")
    .replace(/[^0-9]/g, "");
  return normalized.length >= 9 ? normalized : null;
}

/**
 * 수신 이메일 주소에서 세션코드를 추출한다.
 * 새 형식: {2-6자리 숫자}@verime.kr   → 숫자 반환
 * 구 형식: verify-{8hex}@verifyme.kr  → 8자리 hex 반환 (하위 호환)
 */
function extractSessionCode(toAddress: string): string | null {
  const local = toAddress.split("@")[0] ?? "";

  // 새 형식: 순수 숫자 (2~6자리)
  if (/^\d{2,6}$/.test(local)) return local;

  // 구 형식: verify-{8hex}
  const match = local.match(/^verify-([0-9a-f]{8})$/i);
  if (match) return match[1]!.toLowerCase();

  return null;
}

/**
 * 이메일 raw 본문에서 코드를 추출한다.
 * SMS-to-Email 변환 시 문자 내용이 Subject 또는 Body에 포함된다.
 * - Subject 헤더를 먼저 확인 (대부분의 통신사가 Subject에 SMS 내용을 넣음)
 * - 그 다음 raw body 전체에서 코드 패턴 검색
 */
async function extractBodyCode(
  message: ForwardableEmailMessage,
  sessionCode: string,
): Promise<string | null> {
  // 1) Subject 헤더 확인
  const subject = message.headers.get("subject") ?? "";
  // subject에서 세션코드와 일치하는 숫자 덩어리를 찾는다
  if (subject.replace(/\s/g, "").includes(sessionCode)) {
    return sessionCode;
  }

  // 2) 본문 읽기 (최대 32KB — SMS는 항상 작음)
  try {
    const MAX_BYTES = 32 * 1024;
    const reader = message.raw.getReader();
    const chunks: Uint8Array[] = [];
    let totalBytes = 0;
    let done = false;

    while (!done && totalBytes < MAX_BYTES) {
      const { value, done: d } = await reader.read();
      done = d;
      if (value) {
        chunks.push(value);
        totalBytes += value.byteLength;
      }
    }
    reader.releaseLock();

    const rawText = new TextDecoder("utf-8", { fatal: false }).decode(
      chunks.reduce((acc, chunk) => {
        const merged = new Uint8Array(acc.byteLength + chunk.byteLength);
        merged.set(acc, 0);
        merged.set(chunk, acc.byteLength);
        return merged;
      }, new Uint8Array(0)),
    );

    // 본문에서 세션코드 (숫자) 패턴 검색
    // 공백·줄바꿈 제거 후 코드가 포함되는지 확인
    if (rawText.replace(/\s/g, "").includes(sessionCode)) {
      return sessionCode;
    }

    // base64 인코딩된 본문도 시도 (일부 통신사)
    const base64Match = rawText.match(/Content-Transfer-Encoding:\s*base64[\s\S]*?(?:\r\n|\n)([\s\S]+?)(?:\r\n\r\n|\n\n|--)/i);
    if (base64Match) {
      try {
        const decoded = atob(base64Match[1]!.replace(/\s/g, ""));
        if (decoded.replace(/\s/g, "").includes(sessionCode)) {
          return sessionCode;
        }
      } catch {
        // base64 디코딩 실패는 무시
      }
    }
  } catch (err) {
    console.warn(`[email-receiver] Failed to read raw body: ${String(err)}`);
  }

  return null;
}

/**
 * HMAC-SHA256 서명 생성 (Web Crypto API)
 * 반환값: "sha256=<hex>"
 */
async function signPayload(secret: string, payload: string): Promise<string> {
  const keyBuf = new TextEncoder().encode(secret);
  const msgBuf = new TextEncoder().encode(payload);
  const cryptoKey = await crypto.subtle.importKey(
    "raw",
    keyBuf,
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const sigBuf = await crypto.subtle.sign("HMAC", cryptoKey, msgBuf);
  const hex = Array.from(new Uint8Array(sigBuf))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
  return `sha256=${hex}`;
}

// ---------------------------------------------------------------------------
// Cloudflare Email Worker 핸들러
// ---------------------------------------------------------------------------
export default {
  async email(message: ForwardableEmailMessage, env: Env, _ctx: ExecutionContext): Promise<void> {
    const from = message.from;
    const to = message.to;
    const receivedAt = new Date().toISOString();

    // 1. 통신사 화이트리스트 검증
    const carrier = detectCarrier(from);
    if (!carrier) {
      console.warn(`[email-receiver] Rejected: sender domain not in carrier whitelist — ${from}`);
      message.setReject(`Sender domain not allowed: ${from.split("@")[1]}`);
      return;
    }

    // 2. 발신 전화번호 추출
    const phone = extractPhone(from);
    if (!phone) {
      console.warn(`[email-receiver] Cannot extract phone from: ${from}`);
      message.setReject("Cannot extract phone number from sender address");
      return;
    }

    // 3. 수신 주소에서 세션코드 추출
    const sessionCode = extractSessionCode(to);
    if (!sessionCode) {
      console.warn(`[email-receiver] Invalid To address format: ${to}`);
      message.setReject("Invalid verification address format");
      return;
    }

    // 4. 본문에서 코드 추출 (Subject 또는 Body)
    //    raw 스트림은 여기서 소비됨 — 이후에는 읽을 수 없음
    const bodyCode = await extractBodyCode(message, sessionCode);

    console.log(
      `[email-receiver] from=${from} to=${to} sessionCode=${sessionCode} bodyCode=${bodyCode ?? "none"} carrier=${carrier}`,
    );

    // 5. 백엔드 서버로 전달
    const payloadObj = {
      from,
      to,
      sessionCode,
      bodyCode: bodyCode ?? null,
      subject: message.headers.get("subject") ?? "",
      receivedAt,
      carrier,
      phone,
    };
    const payloadStr = JSON.stringify(payloadObj);
    const signature = await signPayload(env.INBOUND_SECRET, payloadStr);

    const backendUrl = `${env.BACKEND_URL.replace(/\/$/, "")}/api/v1/email/inbound`;

    try {
      const resp = await fetch(backendUrl, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Inbound-Signature": signature,
        },
        body: payloadStr,
      });

      const result = (await resp.json()) as { matched?: boolean; reason?: string };
      console.log(
        `[email-receiver] Backend response: ${resp.status} matched=${result.matched} reason=${result.reason ?? ""}`,
      );
    } catch (err) {
      console.error(`[email-receiver] Failed to POST to backend: ${String(err)}`);
    }
  },
};
