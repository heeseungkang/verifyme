/**
 * Cloudflare Email Worker — Verifyme.kr 이메일 본인인증
 *
 * 인증 흐름:
 *  1. 발신 주소(from) → 전화번호·통신사 추출
 *  2. 수신 주소(to)   → 전화번호 추출 (예: "01044309113@verime.kr" → "01044309113")
 *  3. 이메일 본문/제목 → 4자리 인증코드 추출
 *  4. HMAC-SHA256 서명 후 백엔드 /api/v1/email/inbound 로 전달
 *
 * 환경변수:
 *   BACKEND_URL    — 백엔드 서버 URL (예: https://api.verify.me.kr)
 *   INBOUND_SECRET — 서버의 EMAIL_INBOUND_SECRET 과 동일한 값
 */

import { verifyDkim } from "./dkim";

export interface Env {
  BACKEND_URL: string;
  INBOUND_SECRET: string;
  DKIM_DOH_API?: string;
}

// ---------------------------------------------------------------------------
// 통신사 이메일 도메인 화이트리스트
// ---------------------------------------------------------------------------
const CARRIER_EMAIL_DOMAINS: Record<string, string> = {
  // SK Telecom
  "vmms.nate.com":   "skt",
  "7.co.kr":         "skt",
  "sktmlms.co.kr":   "skt",
  "freemms.co.kr":   "skt",
  // LG U+
  "mmsmail.uplus.co.kr":     "lgu",
  "mmsmailnxxx.uplus.co.kr": "lgu",
  // KT
  "mms.kt.co.kr":      "kt",
  "ktfmms.magicn.com": "kt",
  "lge.co.kr":         "kt",
};

function detectCarrier(emailAddress: string): string | null {
  const domain = emailAddress.split("@")[1]?.toLowerCase() ?? "";
  return CARRIER_EMAIL_DOMAINS[domain] ?? null;
}

/**
 * 통신사 발신 이메일에서 전화번호 추출
 * 예: "01044309113@vmms.nate.com" → "01044309113"
 */
function extractPhoneFromSender(emailAddress: string): string | null {
  const local = emailAddress.split("@")[0] ?? "";
  const normalized = local
    .replace(/[^0-9+]/g, "")
    .replace(/^\+82/, "0")
    .replace(/[^0-9]/g, "");
  return normalized.length >= 9 ? normalized : null;
}

/**
 * 수신 이메일 주소에서 전화번호를 추출한다.
 * 새 형식: {전화번호}@verime.kr  (예: "01044309113@verime.kr" → "01044309113")
 */
function extractToPhone(toAddress: string): string | null {
  const local = toAddress.split("@")[0] ?? "";
  // 한국 휴대폰 번호: 010/011/016/017/018/019로 시작하는 10-11자리
  if (/^01[016789]\d{7,8}$/.test(local)) return local;
  return null;
}

/**
 * 이메일 Subject 또는 본문에서 인증코드를 추출한다.
 * SMS-to-Email 변환 시 문자 내용이 Subject 또는 Body에 포함된다.
 * 코드는 4자리 대문자 영숫자 (예: A7K2)
 */
async function extractBodyCode(
  message: ForwardableEmailMessage,
  rawText: string,
): Promise<string | null> {
  // 코드 패턴: 4자리 대문자 영숫자 (혼동 문자 제외)
  const CODE_PATTERN = /\b([A-HJ-NP-Z2-9]{4})\b/i;

  // 1) Subject 헤더 확인
  const subject = (message.headers.get("subject") ?? "").trim();
  const subjectMatch = subject.match(CODE_PATTERN);
  if (subjectMatch?.[1]) {
    return subjectMatch[1].toUpperCase();
  }

  // 2) 본문에서 코드 탐색 (rawText 는 이미 읽어 둔 전체 메시지)
  try {
    // base64 인코딩된 본문 시도
    const b64Match = rawText.match(
      /Content-Transfer-Encoding:\s*base64[\s\S]*?(?:\r\n|\n)([\s\S]+?)(?:\r\n\r\n|\n\n|--)/i,
    );
    const textToSearch = b64Match
      ? (() => {
          try { return atob(b64Match[1]!.replace(/\s/g, "")); } catch { return rawText; }
        })()
      : rawText;

    // 본문에서 코드 패턴 검색 (공백 무시)
    const bodyMatch = textToSearch.match(CODE_PATTERN);
    if (bodyMatch?.[1]) {
      return bodyMatch[1].toUpperCase();
    }
  } catch (err) {
    console.warn(`[email-receiver] Failed to read raw body: ${String(err)}`);
  }

  return null;
}

/**
 * 메시지 원문 전체를 읽어 Uint8Array 로 반환한다.
 *
 * DKIM 검증은 반드시 원본 바이트 위에서 동작해야 한다.
 * UTF-8 디코딩 후 재인코딩하면 0x80-0xFF 범위 바이트가 U+FFFD(3바이트)로
 * 팽창해 본문 해시가 달라지므로, 이 함수는 바이트를 그대로 돌려준다.
 * 텍스트 처리(코드 추출 등)가 필요한 호출자는 별도로 UTF-8 디코딩하면 된다.
 */
async function readRawMessage(message: ForwardableEmailMessage): Promise<Uint8Array> {
  const MAX_BYTES = 512 * 1024;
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

  const merged = new Uint8Array(totalBytes);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return merged;
}

/**
 * HMAC-SHA256 서명 생성 (Web Crypto API)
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
    const to   = message.to;
    const receivedAt = new Date().toISOString();

    // 1. 통신사 화이트리스트 검증
    const carrier = detectCarrier(from);
    if (!carrier) {
      console.warn(`[email-receiver] Rejected: sender not in carrier whitelist — ${from}`);
      message.setReject(`Sender domain not allowed: ${from.split("@")[1]}`);
      return;
    }

    // 2. 수신 주소에서 전화번호 추출 (새 형식: {phone}@verime.kr)
    const toPhone = extractToPhone(to);
    if (!toPhone) {
      console.warn(`[email-receiver] Invalid To address format: ${to}`);
      message.setReject("Invalid verification address format — expected {phone}@verime.kr");
      return;
    }

    // 3. 발신 전화번호 추출 (통신사 이메일에서)
    const senderPhone = extractPhoneFromSender(from);

    // 4. 원문 전체를 읽고 스푸핑 여부 확인.
    //    DKIM 서명이 있고 실패하면 위조로 간주해 거부한다 (From 헤더 커밋).
    //    raw 는 Uint8Array 원본 바이트다 — UTF-8 디코딩 시 0x80-0xFF 바이트가
    //    U+FFFD(3바이트)로 팽창해 본문 해시가 달라지므로 바이트 그대로 검증한다.
    const rawBytes = await readRawMessage(message);
    const senderDomain = from.split("@")[1]?.toLowerCase() ?? "";
    const dkim = await verifyDkim(rawBytes, env, senderDomain);
    // 서명이 "확정적으로 검증 가능했는데 실패"한 경우만 스푸핑으로 간주해 거부한다.
    // DNS/알고리즘 등으로 검증 자체가 불가능한 경우(verifiable=false)는
    // 정상 통신사 게이트웨이를 차단하지 않도록 통과시킨다.
    if (dkim.signed && dkim.verifiable && !dkim.verified) {
      console.warn(`[email-receiver] Rejected: DKIM signature invalid for carrier sender (${dkim.reason})`);
      message.setReject("Email failed DKIM verification — possible sender spoofing");
      return;
    }

    // 5. 본문/제목에서 인증코드 추출 (텍스트 처리용 별도 UTF-8 디코딩)
    const rawText = new TextDecoder("utf-8", { fatal: false, ignoreBOM: false }).decode(rawBytes);
    const bodyCode = await extractBodyCode(message, rawText);

    // Security: 로그에 전화번호나 인증코드는 절대 남기지 않는다 (PIPA).
    // 세션·통신사·코드 유무 같은 비식별 상관값만 기록한다.
    console.log(
      `[email-receiver] toPhoneTail=${toPhone.slice(-4)} bodyCode=${bodyCode ? "yes" : "none"} carrier=${carrier} dkim=${dkim.signed ? (dkim.verified ? "ok" : "bad") : "none"}`,
    );

    // 5. 백엔드로 전달
    const payloadObj = {
      from,
      to,
      toPhone,
      bodyCode: bodyCode ?? null,
      subject:  message.headers.get("subject") ?? "",
      receivedAt,
      carrier,
      phone: senderPhone ?? toPhone,
    };
    const payloadStr = JSON.stringify(payloadObj);
    const signature  = await signPayload(env.INBOUND_SECRET, payloadStr);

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
