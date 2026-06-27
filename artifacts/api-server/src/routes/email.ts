/**
 * 이메일 기반 본인인증 라우트 (Resend Inbound 연동)
 *
 * 동작 흐름:
 *  1. 고객 앱 → POST /v1/verify/email/request { phone, carrier: "skt"|"kt"|"lgu" }
 *  2. 서버 → { sessionId, targetEmail: "01012345678@verime.kr", code: "A7K2", expiresAt }
 *  3. 사용자가 폰 문자앱에서 수신자를 01012345678@verime.kr, 내용에 A7K2 입력해 문자(SMS) 발송
 *     → 통신사가 자동으로 MMS-to-Email 변환
 *  4. Resend Inbound → POST /v1/email/inbound/resend  (Bearer 토큰)
 *  5. 서버: toPhone + bodyCode → 세션 조회 → 통신사 검증 → verified 업데이트
 *  6. 고객 앱 → GET /v1/verify/email/status/:sessionId → { status: "verified" }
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
import { db, verificationSessionsTable } from "@workspace/db";
import { eq, and, sql } from "drizzle-orm";
import { requireApiKey, logUsage, type ApiKeyRequest } from "../middlewares/requireApiKey";
import { logger } from "../lib/logger";

const router = Router();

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

const CARRIER_CANONICAL: Record<string, string> = {
  skt: "skt",
  kt:  "kt",
  lgu: "lgu",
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
  const chars = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  let code = "";
  for (let i = 0; i < 4; i++) {
    code += chars[Math.floor(Math.random() * chars.length)];
  }
  return code;
}

/**
 * Cloudflare Worker → 서버 HMAC 서명 검증 (레거시 지원)
 */
function verifyInboundSignature(rawBody: string, signature: string): boolean {
  const secret = process.env.EMAIL_INBOUND_SECRET;
  if (!secret) {
    logger.warn("EMAIL_INBOUND_SECRET is not set — inbound signature verification skipped in dev");
    return process.env.NODE_ENV !== "production";
  }
  const expected = "sha256=" + crypto.createHmac("sha256", secret).update(rawBody).digest("hex");
  try {
    return crypto.timingSafeEqual(Buffer.from(signature), Buffer.from(expected));
  } catch {
    return false;
  }
}

/**
 * Resend Inbound 웹훅 Bearer 토큰 검증
 * Authorization: Bearer <EMAIL_INBOUND_SECRET>
 */
function verifyResendBearer(authHeader: string): boolean {
  const secret = process.env.EMAIL_INBOUND_SECRET;
  if (!secret) {
    logger.warn("EMAIL_INBOUND_SECRET not set — Resend bearer skipped in dev");
    return process.env.NODE_ENV !== "production";
  }
  const token = authHeader.replace(/^Bearer\s+/i, "").trim();
  try {
    return crypto.timingSafeEqual(Buffer.from(token), Buffer.from(secret));
  } catch {
    return false;
  }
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
}): Promise<{ ok: boolean; reason: string; carrier?: string; phone?: string; sessionId?: string }> {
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
      const codeMatch    = meta.code === bodyCode.toUpperCase().trim();
      const carrierMatch = !meta.carrier || CARRIER_CANONICAL[meta.carrier] === fromCarrier;
      return codeMatch && carrierMatch;
    } catch {
      return false;
    }
  });

  if (!matchedSession) {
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

  return { ok: true, reason: "matched", carrier: fromCarrier, phone: toPhone, sessionId: matchedSession.id };
}

/**
 * 이메일 본문/제목에서 4자리 영숫자 인증코드를 추출한다.
 * 우선순위: subject → text body
 */
function extractCode(subject?: string, text?: string): string | null {
  const CODE_RE = /\b([A-Z0-9]{4})\b/;
  for (const src of [subject, text]) {
    if (!src) continue;
    const m = src.toUpperCase().match(CODE_RE);
    if (m) return m[1]!;
  }
  return null;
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
    try {
      const meta = session.metadata ? JSON.parse(session.metadata) : {};
      carrier = meta.carrier ?? null;
    } catch { /* ignore */ }

    res.json({
      sessionId,
      status,
      phone: session.phone,
      carrier,
      expiresAt: session.expiresAt,
      verifiedAt: session.verifiedAt ?? null,
    });
  },
);

// ---------------------------------------------------------------------------
// POST /v1/email/inbound/resend  ← Resend Inbound 웹훅 (새 경로)
// ---------------------------------------------------------------------------
router.post("/v1/email/inbound/resend", async (req, res) => {
  // Bearer 토큰 인증 (EMAIL_INBOUND_SECRET)
  const authHeader = String(req.headers["authorization"] ?? "");
  if (!verifyResendBearer(authHeader)) {
    logger.warn({ ip: req.ip }, "Resend inbound bearer verification failed");
    res.status(401).json({ error: "Unauthorized" });
    return;
  }

  // Resend 웹훅 payload 파싱
  // 형식 A: { type: "email.received", created_at: "...", data: { from, to, subject, text, html, ... } }
  // 형식 B: flat { from, to, subject, text, html, ... }
  const raw = req.body as Record<string, unknown>;
  const emailData = (raw["data"] as Record<string, unknown>) ?? raw;

  const fromRaw = String(emailData["from"] ?? "");
  const toRaw   = emailData["to"];
  const subject = String(emailData["subject"] ?? "");
  const text    = String(emailData["text"] ?? emailData["body_text"] ?? "");

  // to: 배열 또는 문자열
  let toAddress = "";
  if (Array.isArray(toRaw)) {
    toAddress = String(toRaw[0] ?? "");
  } else {
    toAddress = String(toRaw ?? "");
  }

  // "Display Name <addr@domain>" 형식 처리
  const cleanEmail = (addr: string) => {
    const m = addr.match(/<([^>]+)>/);
    return m ? m[1]! : addr.trim();
  };
  const from = cleanEmail(fromRaw);
  const to   = cleanEmail(toAddress);

  logger.info({ from, to, subject, textPreview: text.slice(0, 80) }, "Resend inbound received");

  // 수신 주소에서 전화번호 추출 (예: 01044309113@verime.kr → 01044309113)
  const toPhone = extractPhoneFromEmail(to);
  if (!toPhone) {
    logger.warn({ to }, "Cannot extract phone from To address");
    res.json({ matched: false, reason: "invalid_to_address" });
    return;
  }

  // 본문/제목에서 코드 추출
  const bodyCode = extractCode(subject, text);

  const result = await matchAndVerify({ from, to, toPhone, bodyCode, receivedAt: String(raw["created_at"] ?? "") });

  res.json({ matched: result.ok, reason: result.reason, carrier: result.carrier, phone: result.phone });
});

// ---------------------------------------------------------------------------
// POST /v1/email/inbound  (Cloudflare Worker → 서버, 레거시 유지)
// ---------------------------------------------------------------------------
router.post("/v1/email/inbound", async (req, res) => {
  const rawBody  = req.rawBody?.toString("utf8") ?? JSON.stringify(req.body);
  const signature = String(req.headers["x-inbound-signature"] ?? "");

  if (!verifyInboundSignature(rawBody, signature)) {
    logger.warn({ ip: req.ip }, "Email inbound signature verification failed");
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
      phone:     z.string().min(9).max(15).optional(),
      subject:   z.string().optional(),
      receivedAt: z.string().datetime().optional(),
    })
    .safeParse(req.body);

  if (!parsed.success) {
    logger.warn({ errors: parsed.error.issues }, "Email inbound invalid payload");
    res.status(400).json({ error: "Invalid inbound payload" });
    return;
  }

  const { from, to, toPhone, bodyCode, receivedAt } = parsed.data;

  const result = await matchAndVerify({ from, to, toPhone, bodyCode, receivedAt });
  res.json({ matched: result.ok, reason: result.reason, carrier: result.carrier, phone: result.phone });
});

export default router;
