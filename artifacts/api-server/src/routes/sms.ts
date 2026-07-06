/**
 * SMS 기반 본인인증 라우트
 *
 * POST /v1/verify/sms/request  — 세션 생성, 인증번호 + 발송 대상 번호 반환
 * GET  /v1/verify/sms/status/:sessionId — 인증 결과 폴링
 * POST /v1/sms/webhook          — Android 앱에서 수신 SMS 전달 (HMAC 보호)
 *
 * 동작 흐름:
 *  1. 고객 앱 → POST /v1/verify/sms/request { phone: "01012345678" }
 *  2. 서버 → { sessionId, otp: "382940", targetPhone: "01038239113", message: "..." }
 *  3. 사용자가 01038239113 으로 "382940" 문자 발송
 *  4. Android 수신 앱 → POST /v1/sms/webhook { from, body, receivedAt } + X-Webhook-Signature
 *  5. 서버: 발신번호 + OTP 매칭 → 세션 verified 업데이트
 *  6. 고객 앱 → GET /v1/verify/sms/status/:sessionId → { status: "verified" }
 */

import { Router } from "express";
import { z } from "zod";
import crypto from "crypto";
import { db, verificationSessionsTable, smsDevicesTable } from "@workspace/db";
import { notifyFinauthOtp, getSetupSessionStatus } from "../lib/id-card-automation";
import { eq, and, sql, isNull } from "drizzle-orm";
import { requireApiKey, logUsage, type ApiKeyRequest } from "../middlewares/requireApiKey";
import { logger } from "../lib/logger";

const router = Router();

/** 수신 전용 전화번호 (Android 앱이 이 번호로 문자를 받음) */
const TARGET_PHONE = "05059501472";
const SESSION_TTL_MS = 10 * 60 * 1000; // 10분

function generateOtp(): string {
  return String(crypto.randomInt(1000, 9999));
}

/**
 * 웹훅 요청의 HMAC-SHA256 서명을 등록된 기기별 secret과 대조해 검증한다.
 *
 * 서명 형식: "sha256=<hex>", 생성식: HMAC-SHA256(deviceSecret, body_string)
 *
 * 과거의 전역 SMS_WEBHOOK_SECRET 모델을 제거했다. 이제는 sms_devices 테이블에
 * 저장된, revoke되지 않은 기기 secret 중 하나와 서명이 일치해야만 통과한다.
 * → 공개 APK에서 추출한 (전역) secret이나 revoke된 기기의 secret으로 위조한
 *   요청은 일치하는 활성 기기가 없으므로 항상 거부된다.
 *
 * 성능: 활성 기기 수는 소수이므로 전체 순회 + timing-safe 비교로 충분하다.
 * X-Device-Id 헤더가 오면 해당 기기만 우선 조회하는 fast-path를 쓴다.
 */
async function verifyWebhookSignature(
  rawBody: string,
  signature: string,
  deviceIdHeader: string,
): Promise<{ ok: boolean; deviceId?: string }> {
  if (!signature) return { ok: false };

  const matches = (secret: string): boolean => {
    const expected =
      "sha256=" + crypto.createHmac("sha256", secret).update(rawBody).digest("hex");
    try {
      return crypto.timingSafeEqual(Buffer.from(signature), Buffer.from(expected));
    } catch {
      return false;
    }
  };

  // Fast-path: 유효한 UUID 형태의 X-Device-Id가 오면 그 기기만 조회
  if (deviceIdHeader && /^[0-9a-f-]{36}$/i.test(deviceIdHeader)) {
    const [device] = await db
      .select({ id: smsDevicesTable.id, secret: smsDevicesTable.secret })
      .from(smsDevicesTable)
      .where(and(eq(smsDevicesTable.id, deviceIdHeader), isNull(smsDevicesTable.revokedAt)))
      .limit(1);
    if (device && matches(device.secret)) return { ok: true, deviceId: device.id };
    return { ok: false };
  }

  // Fallback: 활성(미-revoke) 기기 전체를 순회하며 일치 여부 확인
  const devices = await db
    .select({ id: smsDevicesTable.id, secret: smsDevicesTable.secret })
    .from(smsDevicesTable)
    .where(isNull(smsDevicesTable.revokedAt));

  for (const device of devices) {
    if (matches(device.secret)) return { ok: true, deviceId: device.id };
  }
  return { ok: false };
}

/**
 * SMS 본문에서 첫 번째 4자리 연속 숫자를 OTP로 추출한다.
 */
function extractOtpFromBody(body: string): string | null {
  const match = body.match(/\b(\d{4})\b/);
  return match ? match[1]! : null;
}

// ---------------------------------------------------------------------------
// POST /v1/verify/sms/request
// ---------------------------------------------------------------------------
router.post("/v1/verify/sms/request", requireApiKey("sms"), async (req: ApiKeyRequest, res) => {
  const parsed = z.object({ phone: z.string().min(9).max(16) }).safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message ?? "Invalid request" });
    return;
  }

  // 전화번호를 숫자만으로 정규화해 저장 (국제형식 +82xx → 0xx 변환, 하이픈 제거)
  const rawPhone = parsed.data.phone;
  const phone = rawPhone
    .replace(/[^0-9+]/g, "")
    .replace(/^\+82/, "0")
    .replace(/[^0-9]/g, "");
  const otp = generateOtp();
  const sessionId = crypto.randomUUID();
  const expiresAt = new Date(Date.now() + SESSION_TTL_MS);

  await db.insert(verificationSessionsTable).values({
    id: sessionId,
    userId: req.apiUserId!,
    apiKeyId: req.apiKeyId!,
    method: "sms",
    status: "pending",
    phone,
    metadata: JSON.stringify({ otp }),
    expiresAt,
  });

  logger.info({ sessionId, phone: phone.slice(-4) }, "SMS verification session created");

  res.status(201).json({
    sessionId,
    otp,
    targetPhone: TARGET_PHONE,
    expiresAt: expiresAt.toISOString(),
    message: `${phone} 에서 ${TARGET_PHONE} 으로 아래 인증번호를 문자로 발송해 주세요.\n인증번호: ${otp}`,
    instructions: {
      ko: `휴대폰 문자 앱을 열고 ${TARGET_PHONE} 으로 "${otp}" 을(를) 발송하세요.`,
      en: `Open your SMS app and send "${otp}" to ${TARGET_PHONE}.`,
    },
  });
});

// ---------------------------------------------------------------------------
// GET /v1/verify/sms/status/:sessionId
// ---------------------------------------------------------------------------
router.get(
  "/v1/verify/sms/status/:sessionId",
  requireApiKey("sms"),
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

    let error: string | null = null;
    if (status === "failed" && session.metadata) {
      try {
        error = JSON.parse(session.metadata).error ?? null;
      } catch {
        error = null;
      }
    }

    res.json({
      sessionId,
      status,
      phone: session.phone,
      expiresAt: session.expiresAt,
      verifiedAt: session.verifiedAt ?? null,
      error,
    });
  },
);

// ---------------------------------------------------------------------------
// POST /v1/sms/webhook  (Android 앱 → 서버, 내부 전용)
// ---------------------------------------------------------------------------
router.post("/v1/sms/webhook", async (req, res) => {
  // app.ts의 verify 콜백이 보존한 원시 바이트로 HMAC 검증 (byte-exact)
  const rawBody = req.rawBody?.toString("utf8") ?? JSON.stringify(req.body);
  // APK는 "X-Signature" 헤더로 전송 (x-webhook-signature는 구버전 이름)
  const signature = String(
    req.headers["x-signature"] ?? req.headers["x-webhook-signature"] ?? ""
  );
  const deviceIdHeader = String(req.headers["x-device-id"] ?? "");

  const verified = await verifyWebhookSignature(rawBody, signature, deviceIdHeader);
  if (!verified.ok) {
    logger.warn({ ip: req.ip }, "Webhook signature verification failed");
    res.status(401).json({ error: "Invalid webhook signature" });
    return;
  }

  // 마지막 사용 시각 기록 (검증 통과한 기기). 실패해도 본 처리는 계속.
  if (verified.deviceId) {
    void db
      .update(smsDevicesTable)
      .set({ lastUsedAt: new Date() })
      .where(eq(smsDevicesTable.id, verified.deviceId))
      .catch(() => {});
  }

  const parsed = z
    .object({
      from: z.string().min(10).max(20),
      body: z.string().min(1).max(500),
      // APK는 Unix ms 숫자로 전송; 문자열 ISO도 허용
      receivedAt: z.union([z.number(), z.string()]).optional(),
    })
    .safeParse(req.body);

  if (!parsed.success) {
    res.status(400).json({ error: "Invalid webhook payload" });
    return;
  }

  const { from, body: smsBody, receivedAt } = parsed.data;
  // 요청 측과 동일한 정규화: +82XX → 0XX, 그 외 비숫자 제거
  const normalizedFrom = from
    .replace(/[^0-9+]/g, "")
    .replace(/^\+82/, "0")
    .replace(/[^0-9]/g, "");

  // "[Web발신]" 문구가 포함된 문자는 휴대폰이 아닌 웹 발송 서비스(스푸핑 가능성)로 온 것이므로
  // OTP 일치 여부와 무관하게 즉시 인증 실패 처리한다.
  if (smsBody.includes("[Web발신]")) {
    const now = new Date();
    const pendingSessions = await db
      .select()
      .from(verificationSessionsTable)
      .where(
        and(
          eq(verificationSessionsTable.method, "sms"),
          eq(verificationSessionsTable.status, "pending"),
          eq(verificationSessionsTable.phone, normalizedFrom),
          sql`${verificationSessionsTable.expiresAt} > ${now}`,
        ),
      )
      .orderBy(sql`${verificationSessionsTable.createdAt} DESC`)
      .limit(1);

    const targetSession = pendingSessions[0];
    if (targetSession) {
      await db
        .update(verificationSessionsTable)
        .set({
          status: "failed",
          metadata: JSON.stringify({
            error: "WEB_SENDER",
            detail: "핸드폰에서 보낸 문자가 아닙니다",
          }),
        })
        .where(
          and(
            eq(verificationSessionsTable.id, targetSession.id),
            eq(verificationSessionsTable.status, "pending"),
          ),
        );
      logger.warn(
        { from: normalizedFrom, sessionId: targetSession.id },
        "SMS webhook rejected — [Web발신] 문자는 휴대폰에서 보낸 문자가 아닙니다",
      );
    } else {
      logger.warn({ from: normalizedFrom }, "SMS webhook rejected — [Web발신] 문자 (매칭 세션 없음)");
    }

    res.json({ matched: false, reason: "web_sender" });
    return;
  }

  const otp = extractOtpFromBody(smsBody);
  if (!otp) {
    logger.info({ from: normalizedFrom }, "No 6-digit OTP found in SMS body");
    res.json({ matched: false, reason: "no_otp_in_body" });
    return;
  }

  // 금융인증서 setup 세션 대기 중이면 OTP 자동 전달 (최초 1회 등록)
  if (getSetupSessionStatus() === "active") {
    const consumed = notifyFinauthOtp(otp);
    if (consumed) {
      logger.info({ otp, from: normalizedFrom }, "금융인증서 OTP 자동 전달 — 수동 confirm 불필요");
      res.json({ matched: true, reason: "finauth_auto_confirm" });
      return;
    }
  }

  // 발신번호 + OTP로 매칭되는 가장 최근 pending 세션 1건만 조회
  const now = new Date();
  const sessions = await db
    .select()
    .from(verificationSessionsTable)
    .where(
      and(
        eq(verificationSessionsTable.method, "sms"),
        eq(verificationSessionsTable.status, "pending"),
        eq(verificationSessionsTable.phone, normalizedFrom),
        sql`${verificationSessionsTable.expiresAt} > ${now}`,
      ),
    )
    .orderBy(sql`${verificationSessionsTable.createdAt} DESC`)
    .limit(20);

  // OTP가 일치하는 가장 최근 세션 단 1건만 처리 (중복 인증 방지)
  const matchedSession = sessions.find((session) => {
    try {
      const meta = session.metadata ? JSON.parse(session.metadata) : {};
      return meta.otp === otp;
    } catch {
      return false;
    }
  });

  if (!matchedSession) {
    if (sessions.length === 0) {
      logger.info({ from: normalizedFrom, otp }, "No matching session for SMS webhook — no pending session for this phone");
    } else {
      // 세션은 있지만 OTP가 다른 경우 — 어떤 OTP가 기대됐는지 로그
      const expectedOtps = sessions.map((s) => {
        try { return JSON.parse(s.metadata ?? "{}").otp ?? "?"; } catch { return "?"; }
      });
      logger.info({ from: normalizedFrom, otp, expectedOtps, sessionCount: sessions.length }, "No matching session for SMS webhook — OTP mismatch");
    }
    res.json({ matched: false, reason: "no_session_match" });
    return;
  }

  // OTP 일치 → 단일 세션만 verified 업데이트 (원자적 처리: status=pending 조건 재확인)
  const updateResult = await db
    .update(verificationSessionsTable)
    .set({
      status: "verified",
      verifiedAt: receivedAt ? new Date(receivedAt) : new Date(),
      metadata: JSON.stringify({ otp, verifiedFrom: normalizedFrom }),
    })
    .where(
      and(
        eq(verificationSessionsTable.id, matchedSession.id),
        eq(verificationSessionsTable.status, "pending"),
      ),
    );

  if (!updateResult.rowCount || updateResult.rowCount === 0) {
    // 이미 다른 요청이 먼저 처리한 경우
    logger.info({ sessionId: matchedSession.id }, "Session already verified by concurrent request");
    res.json({ matched: false, reason: "already_verified" });
    return;
  }

  await logUsage(matchedSession.userId, matchedSession.apiKeyId!, "sms", "success").catch(() => {});
  logger.info({ sessionId: matchedSession.id, from: normalizedFrom }, "SMS verification succeeded");

  res.json({ matched: true, count: 1 });
});

// ---------------------------------------------------------------------------
// POST /v1/sms/heartbeat  (Android 앱 → 서버, 기기 생존 신호)
//
// 앱이 주기적으로 서명된 핑을 보내 서버가 기기의 생존 여부를 알 수 있게 한다.
// 실제 SMS 수신이 없어도 lastSeenAt이 갱신되므로, 관리자 화면의 "전달 끊김 의심"
// 배지가 산발적 SMS 부재(정상)를 오탐하지 않게 된다.
//
// Headers: X-Device-Id (기기 UUID), X-Signature (sha256=<hmac>)
// Body:    { "ts": "<ISO timestamp>" }
// ---------------------------------------------------------------------------
router.post("/v1/sms/heartbeat", async (req, res) => {
  const rawBody = req.rawBody?.toString("utf8") ?? JSON.stringify(req.body);
  const signature = String(
    req.headers["x-signature"] ?? req.headers["x-webhook-signature"] ?? ""
  );
  const deviceIdHeader = String(req.headers["x-device-id"] ?? "");

  const verified = await verifyWebhookSignature(rawBody, signature, deviceIdHeader);
  if (!verified.ok) {
    logger.warn({ ip: req.ip }, "Heartbeat signature verification failed");
    res.status(401).json({ error: "Invalid heartbeat signature" });
    return;
  }

  if (verified.deviceId) {
    void db
      .update(smsDevicesTable)
      .set({ lastSeenAt: new Date() })
      .where(eq(smsDevicesTable.id, verified.deviceId))
      .catch(() => {});
  }

  res.json({ ok: true });
});

export default router;
