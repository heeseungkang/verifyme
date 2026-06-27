/**
 * Cloudflare Email Worker — Verifyme.kr 이메일 본인인증
 *
 * verime.kr 도메인으로 수신된 이메일을 처리한다:
 *  1. 발신 주소(from)에서 전화번호·통신사를 추출한다.
 *  2. 수신 주소(to)에서 세션코드를 추출한다.
 *     - 새 형식: {4자리숫자}@verime.kr  (예: 9542@verime.kr)
 *     - 구 형식: verify-{8hex}@verifyme.kr  (하위 호환)
 *  3. HMAC-SHA256 서명을 생성하고 백엔드 서버 /api/v1/email/inbound 로 전달한다.
 *
 * 배포: wrangler deploy --env production
 * 환경변수 (Cloudflare 대시보드 or wrangler secret):
 *   BACKEND_URL    — 백엔드 서버 URL (예: https://api.verifyme.kr)
 *   INBOUND_SECRET — 서버의 EMAIL_INBOUND_SECRET 과 동일한 값
 */

export interface Env {
  BACKEND_URL: string;
  INBOUND_SECRET: string;
}

// ---------------------------------------------------------------------------
// 통신사 이메일 도메인 화이트리스트 (서버의 email.ts 와 동일하게 유지)
// ---------------------------------------------------------------------------
const CARRIER_EMAIL_DOMAINS: Record<string, string> = {
  // SK Telecom
  "7.co.kr":         "skt",
  "vmms.nate.com":   "skt",
  "sktmlms.co.kr":   "skt",
  "freemms.co.kr":   "skt_mvno",
  // LG U+
  "mmsmail.uplus.co.kr":     "lgu",
  "mmsmailnxxx.uplus.co.kr": "lgu",
  // KT
  "ktfmms.magicn.com": "kt",
  "lge.co.kr":         "kt_mvno",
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
 *
 * 새 형식: {2-6자리 숫자}@verime.kr → 숫자 문자열 반환
 *   예: "9542@verime.kr" → "9542"
 *
 * 구 형식 (하위 호환): verify-{8hex}@verifyme.kr → 8자리 hex 반환
 *   예: "verify-a3f9x2k1@verifyme.kr" → "a3f9x2k1"
 */
function extractSessionCode(toAddress: string): string | null {
  const local = toAddress.split("@")[0] ?? "";

  // 새 형식: 2~6자리 순수 숫자
  if (/^\d{2,6}$/.test(local)) {
    return local;
  }

  // 구 형식: verify-{8hex}
  const match = local.match(/^verify-([0-9a-f]{8})$/i);
  if (match) return match[1]!.toLowerCase();

  return null;
}

/**
 * HMAC-SHA256 서명 생성 (Web Crypto API — Cloudflare Workers 환경)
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

    // 3. 수신 주소에서 세션코드 추출 (새 형식 우선, 구 형식 폴백)
    const sessionCode = extractSessionCode(to);
    if (!sessionCode) {
      console.warn(`[email-receiver] Invalid To address format: ${to}`);
      message.setReject("Invalid verification address format");
      return;
    }

    console.log(`[email-receiver] from=${from} to=${to} sessionCode=${sessionCode} carrier=${carrier}`);

    // 4. 백엔드 서버로 전달
    const payloadObj = {
      from,
      to,
      sessionCode,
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

      if (!resp.ok && resp.status !== 200) {
        console.error(`[email-receiver] Backend error: ${resp.status}`);
      }
    } catch (err) {
      console.error(`[email-receiver] Failed to POST to backend: ${String(err)}`);
    }
  },
};
