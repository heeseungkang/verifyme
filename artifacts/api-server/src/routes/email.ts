/**
 * 이메일 기반 본인인증 라우트 (Resend Inbound 연동)
 *
 * 동작 흐름:
 *  1. 고객 앱 → POST /v1/verify/email/request { phone, carrier: "skt"|"kt"|"lgu" }
 *  2. 서버 → { sessionId, targetEmail: "01012345678@verime.kr", code: "A7K2", expiresAt }
 *  3. 사용자가 폰 문자앱에서 수신자를 01012345678@verime.kr, 내용에 A7K2 입력해 문자(SMS) 발송
 *     → 통신사가 자동으로 MMS-to-Email 변환
 *  4. Resend 이메일 수신 → email.received 웹훅 → POST /api/v1/email/inbound/resend
 *  5. 서버: email_id → resend.emails.receiving.get() → from/to/text 파싱
 *  6. toPhone + bodyCode → 세션 조회 → 통신사 검증 → verified 업데이트
 *  7. 고객 앱 → GET /v1/verify/email/status/:sessionId → { status: "verified" }
 *
 * 수신 이메일 도메인: verime.kr
 * 수신 이메일 형식: {전화번호}@verime.kr  (예: 01012345678@verime.kr)
 * 인증 코드 형식: 4자리 대문자 영숫자  (예: A7K2)
 *
 * 통신사 발신 이메일 도메인:
 *  SK Telecom: vmms.nate.com, 7.co.kr, sktmlms.co.kr
 *  LG U+:      mmsmail.uplus.co.kr, mmsmailnxxx.uplus.co.kr
 *  KT:         mms.kt.co.kr, ktfmms.magicn.com
 */

import { Router } from "express";
import { z } from "zod";
import crypto from "crypto";
import { Resend } from "resend";
import { db, verificationSessionsTable } from "@workspace/db";
import { eq, and, sql } from "drizzle-orm";
import { requireApiKey, logUsage, type ApiKeyRequest } from "../middlewares/requireApiKey";
import { logger } from "../lib/logger";

const router = Router();

/** Resend 클라이언트 (verime.kr 전용 키) */
const resend = new Resend(process.env.RESEND_VERIME_API_KEY ?? process.env.RESEND_API_KEY);

/** 수신 이메일 도메인 */
const TARGET_DOMAIN = process.env.EMAIL_TARGET_DOMAIN ?? "verime.kr";

/** 세션 TTL: 15분 */
const SESSION_TTL_MS = 15 * 60 * 1000;

// ---------------------------------------------------------------------------
// 통신사 이메일 도메인 매핑 테이블
// ---------------------------------------------------------------------------
export const CARRIER_EMAIL_DOMAINS: Record<string, string> = {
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


/** 통신사별 대표 발신 도메인 (안내용) */
const CARRIER_EXAMPLE_DOMAINS: Record<string, string> = {
  skt: "vmms.nate.com",
  lgu: "mmsmail.uplus.co.kr",
  kt:  "mms.kt.co.kr",
};

export function detectCarrierFromEmail(email: string): string | null {
  const domain = email.split("@")[1]?.toLowerCase() ?? "";
  return CARRIER_EMAIL_DOMAINS[domain] ?? null;
}

export function extractPhoneFromEmail(email: string): string | null {
  const localPart = email.split("@")[0] ?? "";
  const normalized = localPart
    .replace(/[^0-9+]/g, "")
    .replace(/^\+82/, "0")
    .replace(/[^0-9]/g, "");
  return normalized.length >= 9 ? normalized : null;
}

function generateCode(): string {
  // CSPRNG — Math.random() 대신 crypto.randomInt (SMS 라우트와 동일 규약)
  return String(crypto.randomInt(1000, 9999));
}

/**
 * 이메일 본문/제목에서 4자리 영숫자 인증코드를 추출한다.
 */
function extractCode(subject?: string | null, text?: string | null): string | null {
  const CODE_RE = /\b([0-9]{4})\b/;
  for (const src of [subject, text]) {
    if (!src) continue;
    const m = src.match(CODE_RE);
    if (m) return m[1]!;
  }
  return null;
}

/**
 * 이메일 주소에서 표시명 제거: "Name <addr@domain>" → "addr@domain"
 */
function cleanEmailAddr(addr: string): string {
  const m = addr.match(/<([^>]+)>/);
  return (m ? m[1]! : addr).trim().toLowerCase();
}

// ---------------------------------------------------------------------------
// 공통: toPhone + bodyCode + fromCarrier 로 세션 매칭 및 verified 처리
// ---------------------------------------------------------------------------
async function matchAndVerify(params: {
  from: string;
  to: string;
  toPhone: string;
  bodyCode: string | null | undefined;
  receivedAt?: string;
}): Promise<{ ok: boolean; reason: string; carrier?: string; phone?: string }> {
  const { from, to, toPhone, bodyCode, receivedAt } = params;

  const fromCarrier = detectCarrierFromEmail(from);
  if (!fromCarrier) {
    logger.warn({ from }, "Sender domain not in carrier whitelist");
    return { ok: false, reason: "sender_not_carrier" };
  }

  if (!bodyCode) {
    logger.info({ from, to, toPhone }, "No body code — cannot verify");
    return { ok: false, reason: "no_body_code" };
  }

  const now = new Date();
  const sessions = await db
    .select()
    .from(verificationSessionsTable)
    .where(
      and(
        eq(verificationSessionsTable.method, "email"),
        eq(verificationSessionsTable.status, "pending"),
        eq(verificationSessionsTable.phone, toPhone),
        sql`${verificationSessionsTable.expiresAt} > ${now}`,
      ),
    )
    .orderBy(sql`${verificationSessionsTable.createdAt} DESC`)
    .limit(20);

  const matchedSession = sessions.find((session) => {
    try {
      const meta = session.metadata ? JSON.parse(session.metadata) : {};
      // Code must match. Carrier is NOT checked here — the phone number in the
      // To address already ties the email to the correct subscriber, and users
      // often select the wrong carrier in the UI (e.g. KT MVNO user picks "KT").
      // The actual carrier is detected from the email domain and recorded on success.
      return meta.code === bodyCode.toUpperCase().trim();
    } catch {
      return false;
    }
  });

  if (!matchedSession) {
    // 세션이 존재하지만 코드가 틀린 경우와 아예 세션이 없는 경우를 구분
    if (sessions.length > 0) {
      // 코드 불일치 — 세션 메타에 lastError 기록 (프런트에서 "코드 틀림" 안내용)
      const latestSession = sessions[0]!;
      try {
        const meta = latestSession.metadata ? JSON.parse(latestSession.metadata) : {};
        await db
          .update(verificationSessionsTable)
          .set({ metadata: JSON.stringify({ ...meta, lastError: "wrong_code", lastErrorAt: new Date().toISOString() }) })
          .where(eq(verificationSessionsTable.id, latestSession.id));
      } catch { /* ignore */ }
      logger.info({ from, to, toPhone, bodyCode, fromCarrier }, "Wrong code — session found but code mismatch");
      return { ok: false, reason: "wrong_code" };
    }
    logger.info({ from, to, toPhone, bodyCode, fromCarrier }, "No matching session");
    return { ok: false, reason: "no_session_match" };
  }

  const updateResult = await db
    .update(verificationSessionsTable)
    .set({
      status:     "verified",
      verifiedAt: receivedAt ? new Date(receivedAt) : new Date(),
      metadata:   JSON.stringify({ carrier: fromCarrier, verifiedFrom: from, verifiedTo: to }),
    })
    .where(
      and(
        eq(verificationSessionsTable.id, matchedSession.id),
        eq(verificationSessionsTable.status, "pending"),
      ),
    );

  if (!updateResult.rowCount || updateResult.rowCount === 0) {
    return { ok: false, reason: "already_verified" };
  }

  await logUsage(matchedSession.userId, matchedSession.apiKeyId!, "email", "success").catch(() => {});
  logger.info({ sessionId: matchedSession.id, from, carrier: fromCarrier, toPhone }, "Email verification succeeded");

  return { ok: true, reason: "matched", carrier: fromCarrier, phone: toPhone };
}

// ---------------------------------------------------------------------------
// POST /v1/verify/email/request
// ---------------------------------------------------------------------------
router.post("/v1/verify/email/request", requireApiKey("email"), async (req: ApiKeyRequest, res) => {
  const parsed = z.object({
    phone:   z.string().min(9).max(16),
    carrier: z.enum(["skt", "kt", "lgu"]),
  }).safeParse(req.body);

  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message ?? "Invalid request" });
    return;
  }

  const rawPhone = parsed.data.phone;
  const carrier  = parsed.data.carrier;

  const phone = rawPhone
    .replace(/[^0-9+]/g, "")
    .replace(/^\+82/, "0")
    .replace(/[^0-9]/g, "");

  const code       = generateCode();
  const sessionId  = crypto.randomUUID();
  const expiresAt  = new Date(Date.now() + SESSION_TTL_MS);
  const targetEmail = `${phone}@${TARGET_DOMAIN}`;
  const exampleSender = `${phone}@${CARRIER_EXAMPLE_DOMAINS[carrier] ?? "vmms.nate.com"}`;

  await db.insert(verificationSessionsTable).values({
    id:       sessionId,
    userId:   req.apiUserId!,
    apiKeyId: req.apiKeyId!,
    method:   "email",
    status:   "pending",
    phone,
    metadata: JSON.stringify({ code, carrier }),
    expiresAt,
  });

  logger.info({ sessionId, phone: phone.slice(-4), targetEmail, carrier, code }, "Email verification session created");

  res.status(201).json({
    sessionId,
    targetEmail,
    code,
    carrier,
    expiresAt: expiresAt.toISOString(),
    exampleSender,
    instructions: {
      ko:
        `문자 앱에서 수신자를 "${targetEmail}"로 입력하고, 내용에 "${code}"를 입력한 뒤 발송하세요. ` +
        `통신사가 자동으로 이메일로 변환합니다. (예상 발신 주소: ${exampleSender})`,
    },
  });
});

// ---------------------------------------------------------------------------
// GET /v1/verify/email/status/:sessionId
// ---------------------------------------------------------------------------
router.get(
  "/v1/verify/email/status/:sessionId",
  requireApiKey("email"),
  async (req: ApiKeyRequest, res) => {
    const sessionId = String(req.params["sessionId"] ?? "");
    if (!sessionId.match(/^[0-9a-f-]{36}$/i)) {
      res.status(400).json({ error: "Invalid sessionId" });
      return;
    }

    const [session] = await db
      .select()
      .from(verificationSessionsTable)
      .where(eq(verificationSessionsTable.id, sessionId))
      .limit(1);

    if (!session) {
      res.status(404).json({ error: "Session not found" });
      return;
    }
    if (session.userId !== req.apiUserId!) {
      res.status(403).json({ error: "Forbidden" });
      return;
    }

    const isExpired = new Date() > new Date(session.expiresAt);
    let status = session.status as string;
    if (status === "pending" && isExpired) status = "expired";

    let carrier: string | null = null;
    let lastError: string | null = null;
    try {
      const meta = session.metadata ? JSON.parse(session.metadata) : {};
      carrier = meta.carrier ?? null;
      lastError = (status === "pending" && meta.lastError) ? meta.lastError : null;
    } catch { /* ignore */ }

    res.json({
      sessionId,
      status,
      phone: session.phone,
      carrier,
      lastError,
      expiresAt: session.expiresAt,
      verifiedAt: session.verifiedAt ?? null,
    });
  },
);

// ---------------------------------------------------------------------------
// POST /api/v1/email/inbound/resend  ← Resend email.received 웹훅
// (프로덕션 경로: /api 접두사 필수 — /v1/... 로 보내면 프론트엔드 SPA가 200으로 가로챔)
// ---------------------------------------------------------------------------
router.post("/v1/email/inbound/resend", async (req, res) => {
  const rawBody = req.rawBody?.toString("utf8") ?? JSON.stringify(req.body);
  const webhookSecret = process.env.RESEND_WEBHOOK_SECRET;

  // ① Resend 웹훅 서명 검증 (standardwebhooks 기반)
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let event: any;
  if (webhookSecret) {
    try {
      event = resend.webhooks.verify({
        payload: rawBody,
        headers: {
          id:        String(req.headers["svix-id"] ?? ""),
          timestamp: String(req.headers["svix-timestamp"] ?? ""),
          signature: String(req.headers["svix-signature"] ?? ""),
        },
        webhookSecret,
      });
    } catch (err) {
      logger.warn({ ip: req.ip, err }, "Resend webhook signature verification failed");
      res.status(401).json({ error: "Invalid webhook signature" });
      return;
    }
  } else {
    // RESEND_WEBHOOK_SECRET 미설정 시 개발 환경에서만 허용
    if (process.env.NODE_ENV === "production") {
      logger.error("RESEND_WEBHOOK_SECRET is not set in production");
      res.status(401).json({ error: "Webhook secret not configured" });
      return;
    }
    event = req.body;
    logger.warn("Resend webhook signature verification SKIPPED (dev mode)");
  }

  // ② email.received 이벤트만 처리
  if (event?.type !== "email.received") {
    logger.info({ type: event?.type }, "Resend webhook: ignored non-inbound event");
    res.json({ ok: true, ignored: true });
    return;
  }

  // ③ 웹훅 페이로드에서 직접 from / to / subject 추출
  // ReceivedEmailEventData: { email_id, from, to[], subject, attachments, ... }
  // 본문(text)은 페이로드에 없지만 subject에 코드가 포함됨 (SMS→MMS 변환 시)
  const emailData = event.data as {
    email_id?: string;
    from?: string;
    to?: string[];
    subject?: string;
    created_at?: string;
  };

  const from    = cleanEmailAddr(emailData.from ?? "");
  const toRaw   = Array.isArray(emailData.to) ? (emailData.to[0] ?? "") : "";
  const to      = cleanEmailAddr(toRaw);
  const subject = emailData.subject ?? "";

  logger.info({ from, to, subject }, "Resend inbound: email.received parsed from webhook payload");

  // ④ 수신 주소에서 전화번호 추출 (예: 01044309113@verime.kr → 01044309113)
  const toPhone = extractPhoneFromEmail(to);
  if (!toPhone) {
    logger.warn({ to }, "Cannot extract phone from To address");
    res.json({ matched: false, reason: "invalid_to_address" });
    return;
  }

  // ⑤ 제목에서 인증코드 추출 (SMS 본문 → MMS 이메일 제목으로 변환됨)
  // subject만으로 코드를 못 찾으면 Receiving API로 본문 조회 시도
  let bodyCode = extractCode(subject);

  if (!bodyCode) {
    // 제목에서 코드를 못 찾은 경우 Receiving API 시도 (API 키 권한 있는 경우만)
    const emailId = emailData.email_id ?? "";
    if (emailId) {
      logger.info({ emailId }, "Code not in subject — trying Receiving API");
      const { data: fullEmail } = await resend.emails.receiving.get(emailId).catch(() => ({ data: null, error: null }));
      if (fullEmail) {
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        bodyCode = extractCode(fullEmail.subject, (fullEmail as any).text ?? "");
      }
    }
  }

  const result = await matchAndVerify({
    from,
    to,
    toPhone,
    bodyCode,
    receivedAt: emailData.created_at,
  });

  res.json({ matched: result.ok, reason: result.reason, carrier: result.carrier, phone: result.phone });
});

// ---------------------------------------------------------------------------
// POST /v1/email/inbound  (Cloudflare Worker → 서버, 레거시 유지)
// ---------------------------------------------------------------------------
router.post("/v1/email/inbound", async (req, res) => {
  const rawBody  = req.rawBody?.toString("utf8") ?? JSON.stringify(req.body);
  const signature = String(req.headers["x-inbound-signature"] ?? "");

  const secret = process.env.EMAIL_INBOUND_SECRET;
  let valid = false;
  if (secret) {
    const expected = "sha256=" + crypto.createHmac("sha256", secret).update(rawBody).digest("hex");
    try { valid = crypto.timingSafeEqual(Buffer.from(signature), Buffer.from(expected)); } catch { valid = false; }
  } else {
    valid = process.env.NODE_ENV !== "production";
  }

  if (!valid) {
    res.status(401).json({ error: "Invalid inbound signature" });
    return;
  }

  const parsed = z
    .object({
      from:      z.string().email(),
      to:        z.string().email(),
      toPhone:   z.string().min(9).max(15),
      bodyCode:  z.string().min(1).max(8).nullable().optional(),
      carrier:   z.string(),
      subject:   z.string().optional(),
      receivedAt: z.string().datetime().optional(),
    })
    .safeParse(req.body);

  if (!parsed.success) {
    res.status(400).json({ error: "Invalid inbound payload" });
    return;
  }

  const { from, to, toPhone, bodyCode, receivedAt } = parsed.data;
  const result = await matchAndVerify({ from, to, toPhone, bodyCode, receivedAt });
  res.json({ matched: result.ok, reason: result.reason, carrier: result.carrier, phone: result.phone });
});

export default router;
