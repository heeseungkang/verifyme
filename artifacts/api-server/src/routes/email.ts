/**
 * 이메일 기반 본인인증 라우트 (Cloudflare Email Routing 연동)
 *
 * 동작 흐름:
 *  1. 고객 앱 → POST /v1/verify/email/request { phone, carrier: "skt"|"kt"|"lgu" }
 *  2. 서버 → { sessionId, targetEmail: "01012345678@verime.kr", code: "A7K2", expiresAt }
 *  3. 사용자가 폰 문자앱에서 수신자를 01012345678@verime.kr, 내용에 A7K2 입력해 문자(SMS) 발송
 *     → 통신사가 자동으로 MMS-to-Email 변환
 *  4. Cloudflare Email Worker → POST /v1/email/inbound { from, to, toPhone, bodyCode, carrier, ... } + HMAC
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
// 그룹: skt / lgu / kt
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

/**
 * 사용자가 선택한 통신사 코드 → 정규 그룹 코드로 정규화
 * (UI: skt/kt/lgu 그대로 사용)
 */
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

/**
 * 이메일 주소에서 통신사를 판별한다.
 * 반환값: "skt" | "lgu" | "kt" | null
 */
export function detectCarrierFromEmail(email: string): string | null {
  const domain = email.split("@")[1]?.toLowerCase() ?? "";
  return CARRIER_EMAIL_DOMAINS[domain] ?? null;
}

/**
 * 이메일 주소에서 전화번호를 추출한다.
 * 예: "01044309113@vmms.nate.com" → "01044309113"
 */
export function extractPhoneFromEmail(email: string): string | null {
  const localPart = email.split("@")[0] ?? "";
  const normalized = localPart
    .replace(/[^0-9+]/g, "")
    .replace(/^\+82/, "0")
    .replace(/[^0-9]/g, "");
  return normalized.length >= 9 ? normalized : null;
}

/**
 * 4자리 대문자 영숫자 인증코드 생성 (예: A7K2)
 * 혼동하기 쉬운 문자(O, 0, I, 1)를 제외
 */
function generateCode(): string {
  const chars = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  let code = "";
  for (let i = 0; i < 4; i++) {
    code += chars[Math.floor(Math.random() * chars.length)];
  }
  return code;
}

/**
 * Cloudflare Worker → 서버 간 웹훅 HMAC-SHA256 서명 검증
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
  // 수신자 주소: 전화번호@verime.kr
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
// POST /v1/email/inbound  (Cloudflare Worker → 서버, 내부 전용)
// ---------------------------------------------------------------------------
router.post("/v1/email/inbound", async (req, res) => {
  // byte-exact HMAC 검증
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
      toPhone:   z.string().min(9).max(15),          // Worker가 To 주소에서 추출한 전화번호
      bodyCode:  z.string().min(1).max(8).nullable().optional(), // 이메일 본문/제목에서 추출한 코드
      carrier:   z.string(),                          // Worker가 From 도메인으로 감지한 통신사
      phone:     z.string().min(9).max(15).optional(), // From 주소의 발신 전화번호
      subject:   z.string().optional(),
      receivedAt: z.string().datetime().optional(),
    })
    .safeParse(req.body);

  if (!parsed.success) {
    logger.warn({ errors: parsed.error.issues }, "Email inbound invalid payload");
    res.status(400).json({ error: "Invalid inbound payload" });
    return;
  }

  const { from, to, toPhone, bodyCode, carrier: detectedCarrier, receivedAt } = parsed.data;

  // 통신사 화이트리스트 검증
  const fromCarrier = detectCarrierFromEmail(from);
  if (!fromCarrier) {
    logger.warn({ from }, "Sender domain not in carrier whitelist");
    res.status(403).json({ error: "Sender domain not in allowed carrier list" });
    return;
  }

  // bodyCode 필수 검증 (없으면 인증 불가)
  if (!bodyCode) {
    logger.info({ from, to, toPhone }, "No body code provided — cannot verify");
    res.json({ matched: false, reason: "no_body_code" });
    return;
  }

  // toPhone 으로 pending 세션 조회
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

  // bodyCode + carrier 로 세션 매칭
  const matchedSession = sessions.find((session) => {
    try {
      const meta = session.metadata ? JSON.parse(session.metadata) : {};
      const codeMatch    = meta.code === bodyCode.toUpperCase().trim();
      const carrierMatch = !meta.carrier ||
        CARRIER_CANONICAL[meta.carrier] === fromCarrier;
      return codeMatch && carrierMatch;
    } catch {
      return false;
    }
  });

  if (!matchedSession) {
    logger.info({ from, to, toPhone, bodyCode, fromCarrier }, "No matching email verification session");
    res.json({ matched: false, reason: "no_session_match" });
    return;
  }

  // 원자적 업데이트
  const updateResult = await db
    .update(verificationSessionsTable)
    .set({
      status:     "verified",
      verifiedAt: receivedAt ? new Date(receivedAt) : new Date(),
      metadata:   JSON.stringify({
        carrier:     fromCarrier,
        verifiedFrom: from,
        verifiedTo:  to,
      }),
    })
    .where(
      and(
        eq(verificationSessionsTable.id, matchedSession.id),
        eq(verificationSessionsTable.status, "pending"),
      ),
    );

  if (!updateResult.rowCount || updateResult.rowCount === 0) {
    logger.info({ sessionId: matchedSession.id }, "Email session already verified");
    res.json({ matched: false, reason: "already_verified" });
    return;
  }

  await logUsage(matchedSession.userId, matchedSession.apiKeyId!, "email", "success").catch(() => {});
  logger.info(
    { sessionId: matchedSession.id, from, carrier: fromCarrier, toPhone },
    "Email verification succeeded",
  );

  res.json({ matched: true, carrier: fromCarrier, phone: toPhone });
});

export default router;
