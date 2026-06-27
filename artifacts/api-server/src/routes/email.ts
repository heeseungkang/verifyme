/**
 * 이메일 기반 본인인증 라우트 (Cloudflare Email Routing 연동)
 *
 * 동작 흐름:
 *  1. 고객 앱 → POST /v1/verify/email/request { phone: "01012345678" }
 *  2. 서버 → { sessionId, targetEmail: "9542@verime.kr", expiresAt, ... }
 *  3. 사용자가 폰 문자앱에서 수신자를 9542@verime.kr 로 입력해 문자(SMS) 발송
 *     → 통신사가 자동으로 MMS-to-Email 변환 (발신: 01012345678@7.co.kr 등)
 *  4. Cloudflare Email Worker → POST /v1/email/inbound { from, to, sessionCode, ... } + HMAC
 *  5. 서버: 세션코드 → 세션 조회 → 발신번호·통신사 검증 → verified 업데이트
 *  6. 고객 앱 → GET /v1/verify/email/status/:sessionId → { status: "verified" }
 *
 * 수신 이메일 도메인: verime.kr  (짧은 코드 @ 짧은 도메인)
 * 세션 코드 형식: 4자리 숫자 (예: 9542@verime.kr)
 *
 * 통신사 발신 이메일 도메인:
 *  SK Telecom: 7.co.kr, vmms.nate.com, sktmlms.co.kr
 *  SK MVNO:    freemms.co.kr
 *  LG U+:      mmsmail.uplus.co.kr, mmsmailnxxx.uplus.co.kr
 *  KT:         ktfmms.magicn.com
 *  KT MVNO:    lge.co.kr
 */

import { Router } from "express";
import { z } from "zod";
import crypto from "crypto";
import { db, verificationSessionsTable } from "@workspace/db";
import { eq, and, sql } from "drizzle-orm";
import { requireApiKey, logUsage, type ApiKeyRequest } from "../middlewares/requireApiKey";
import { logger } from "../lib/logger";

const router = Router();

/** 수신 이메일 도메인 — 짧은 숫자코드를 받는 도메인 */
const TARGET_DOMAIN = process.env.EMAIL_TARGET_DOMAIN ?? "verime.kr";

/** 세션 TTL: 15분 */
const SESSION_TTL_MS = 15 * 60 * 1000;

// ---------------------------------------------------------------------------
// 통신사 이메일 도메인 매핑 테이블
// ---------------------------------------------------------------------------
export const CARRIER_EMAIL_DOMAINS: Record<string, string> = {
  // SK Telecom (및 SK 계열 MVNO)
  "7.co.kr":         "skt",
  "vmms.nate.com":   "skt",
  "sktmlms.co.kr":   "skt",
  "freemms.co.kr":   "skt_mvno",
  // LG U+
  "mmsmail.uplus.co.kr":     "lgu",
  "mmsmailnxxx.uplus.co.kr": "lgu",
  // KT (및 KT 계열 MVNO)
  "ktfmms.magicn.com": "kt",
  "lge.co.kr":         "kt_mvno",
};

/**
 * 이메일 주소에서 통신사를 판별한다.
 * 반환값: 통신사 코드 (skt / lgu / kt / skt_mvno / lgu_mvno / kt_mvno) 또는 null
 */
export function detectCarrierFromEmail(email: string): string | null {
  const domain = email.split("@")[1]?.toLowerCase() ?? "";
  return CARRIER_EMAIL_DOMAINS[domain] ?? null;
}

/**
 * 이메일 주소에서 전화번호를 추출한다.
 * 예: "01044309113@7.co.kr" → "01044309113"
 * 숫자만 추출하고 +82 국제 형식을 국내 형식으로 변환한다.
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
 * 4자리 숫자 세션코드 생성 (1000–9999)
 * targetEmail 형식: {code}@verime.kr  (예: 9542@verime.kr)
 */
function generateSessionCode(): string {
  return String(Math.floor(Math.random() * 9000) + 1000);
}

/**
 * Cloudflare Worker → 서버 간 웹훅 HMAC-SHA256 서명을 검증한다.
 * 서명 형식: "sha256=<hex>"
 * 시크릿 환경변수: EMAIL_INBOUND_SECRET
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
  const parsed = z.object({ phone: z.string().min(9).max(16) }).safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message ?? "Invalid request" });
    return;
  }

  // 전화번호 정규화: +82XX → 0XX
  const rawPhone = parsed.data.phone;
  const phone = rawPhone
    .replace(/[^0-9+]/g, "")
    .replace(/^\+82/, "0")
    .replace(/[^0-9]/g, "");

  const sessionCode = generateSessionCode();
  const sessionId = crypto.randomUUID();
  const expiresAt = new Date(Date.now() + SESSION_TTL_MS);
  // 짧은 숫자코드 형식: 9542@verime.kr
  const targetEmail = `${sessionCode}@${TARGET_DOMAIN}`;

  await db.insert(verificationSessionsTable).values({
    id: sessionId,
    userId: req.apiUserId!,
    apiKeyId: req.apiKeyId!,
    method: "email",
    status: "pending",
    phone,
    metadata: JSON.stringify({ sessionCode }),
    expiresAt,
  });

  logger.info({ sessionId, phone: phone.slice(-4), targetEmail }, "Email verification session created");

  res.status(201).json({
    sessionId,
    targetEmail,
    expiresAt: expiresAt.toISOString(),
    carrierEmailExamples: [
      `${phone}@7.co.kr`,
      `${phone}@mmsmail.uplus.co.kr`,
      `${phone}@ktfmms.magicn.com`,
    ],
    message:
      `문자 앱에서 수신자를 ${targetEmail} 로 설정해 전송하면 통신사가 자동으로 이메일로 변환합니다.\n` +
      `(SK 발신: ${phone}@7.co.kr, LG: ${phone}@mmsmail.uplus.co.kr, KT: ${phone}@ktfmms.magicn.com)`,
    instructions: {
      ko:
        `폰 문자 앱(SMS/MMS)을 열고 수신자를 "${targetEmail}"로 입력한 뒤 내용 없이 발송하세요.` +
        " 통신사가 자동으로 이메일로 변환해 발송하며, 발신 주소로 통신사를 확인합니다.",
      en:
        `Open your phone's messaging app, set the recipient to "${targetEmail}", and send an empty message.` +
        " Your carrier automatically converts SMS to email using your carrier email address.",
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
    } catch {
      /* ignore */
    }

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
  const rawBody = req.rawBody?.toString("utf8") ?? JSON.stringify(req.body);
  const signature = String(req.headers["x-inbound-signature"] ?? "");

  if (!verifyInboundSignature(rawBody, signature)) {
    logger.warn({ ip: req.ip }, "Email inbound signature verification failed");
    res.status(401).json({ error: "Invalid inbound signature" });
    return;
  }

  const parsed = z
    .object({
      from: z.string().email(),
      to: z.string().email(),
      // 새 형식: 4자리 숫자 (예: "9542")
      // 구 형식: 8자리 hex (예: "a3f9x2k1") — 하위 호환성 유지
      sessionCode: z.string().min(2).max(8),
      // 사용자가 문자 본문에 입력한 코드 (Worker가 Subject/Body에서 추출)
      bodyCode: z.string().min(2).max(8).nullable().optional(),
      subject: z.string().optional(),
      receivedAt: z.string().datetime().optional(),
    })
    .safeParse(req.body);

  if (!parsed.success) {
    res.status(400).json({ error: "Invalid inbound payload" });
    return;
  }

  const { from, to, sessionCode, bodyCode, receivedAt } = parsed.data;

  // 본문 코드가 존재하면 세션코드와 일치하는지 검증
  if (bodyCode !== undefined && bodyCode !== null && bodyCode !== sessionCode) {
    logger.warn({ from, to, sessionCode, bodyCode }, "Body code does not match session code — rejected");
    res.status(403).json({ error: "Body code mismatch" });
    return;
  }

  // 통신사 화이트리스트 검증
  const fromCarrier = detectCarrierFromEmail(from);
  if (!fromCarrier) {
    logger.warn({ from }, "Sender domain not in carrier whitelist — rejected");
    res.status(403).json({ error: "Sender domain not in allowed carrier list" });
    return;
  }

  // 발신번호 추출
  const fromPhone = extractPhoneFromEmail(from);
  if (!fromPhone) {
    logger.info({ from }, "Cannot extract phone from email sender — not a carrier address");
    res.json({ matched: false, reason: "invalid_sender_format" });
    return;
  }

  // 세션코드로 pending 세션 조회 (JSON 메타데이터 내 sessionCode 매칭)
  const now = new Date();
  const sessions = await db
    .select()
    .from(verificationSessionsTable)
    .where(
      and(
        eq(verificationSessionsTable.method, "email"),
        eq(verificationSessionsTable.status, "pending"),
        eq(verificationSessionsTable.phone, fromPhone),
        sql`${verificationSessionsTable.expiresAt} > ${now}`,
      ),
    )
    .orderBy(sql`${verificationSessionsTable.createdAt} DESC`)
    .limit(20);

  const matchedSession = sessions.find((session) => {
    try {
      const meta = session.metadata ? JSON.parse(session.metadata) : {};
      return meta.sessionCode === sessionCode;
    } catch {
      return false;
    }
  });

  if (!matchedSession) {
    logger.info({ from, to, sessionCode, fromPhone }, "No matching email verification session");
    res.json({ matched: false, reason: "no_session_match" });
    return;
  }

  // 원자적 업데이트: status=pending 조건 재확인
  const updateResult = await db
    .update(verificationSessionsTable)
    .set({
      status: "verified",
      verifiedAt: receivedAt ? new Date(receivedAt) : new Date(),
      metadata: JSON.stringify({
        sessionCode,
        carrier: fromCarrier,
        verifiedFrom: from,
      }),
    })
    .where(
      and(
        eq(verificationSessionsTable.id, matchedSession.id),
        eq(verificationSessionsTable.status, "pending"),
      ),
    );

  if (!updateResult.rowCount || updateResult.rowCount === 0) {
    logger.info({ sessionId: matchedSession.id }, "Email session already verified by concurrent request");
    res.json({ matched: false, reason: "already_verified" });
    return;
  }

  await logUsage(matchedSession.userId, matchedSession.apiKeyId!, "email", "success").catch(() => {});
  logger.info(
    { sessionId: matchedSession.id, from, carrier: fromCarrier },
    "Email verification succeeded",
  );

  res.json({ matched: true, carrier: fromCarrier, phone: fromPhone });
});

export default router;
