/**
 * POST /v1/verify/carrier/request   — trigger carrier OTP via Playwright
 * POST /v1/verify/carrier/confirm   — submit OTP, get verified result
 * GET  /v1/verify/carrier/status/:sessionId — poll session status
 *
 * Supported carriers: kt, skt, lgu, kt_mvno, skt_mvno, lgu_mvno
 * MVNO variants share the base carrier automation (same verification flow).
 * All routes require a valid API key (X-API-Key header).
 * Carrier verifications count against the plan quota (see requireApiKey).
 */

import { Router } from "express";
import { z } from "zod";
import { db, verificationSessionsTable } from "@workspace/db";
import { eq, and } from "drizzle-orm";
import crypto from "crypto";
import { requireApiKey, logUsage, type ApiKeyRequest } from "../middlewares/requireApiKey";
import {
  startCarrierVerification,
  confirmCarrierVerification,
  getLiveSession,
} from "../lib/carriers/index";
import { getLatestShot, stopCapture } from "../lib/carrier-shots";
import { fireWebhook } from "../lib/webhook";
import { logger } from "../lib/logger";

const router = Router();

const CARRIER_ENUM = ["kt", "skt", "lgu", "kt_mvno", "skt_mvno", "lgu_mvno"] as const;

const PORTAL_ENUM = ["kt", "skt", "lgu"] as const;

const CarrierRequestBody = z.object({
  phone: z.string().min(10).max(11),
  carrier: z.enum(CARRIER_ENUM),
  name: z.string().min(1),
  birthdate: z.string().length(6),
  /**
   * 주민번호 뒷 첫 번째 자리 (성별 코드).
   *   1 = 남자 (2000년 이전 출생)
   *   2 = 여자 (2000년 이전 출생)
   *   3 = 남자 (2000년 이후 출생)
   *   4 = 여자 (2000년 이후 출생)
   * 통신사 본인인증 시 필요합니다.
   * 생략하면 기본값 "1"이 사용됩니다.
   */
  genderDigit: z.string().length(1).regex(/^[1-4]$/).optional(),
  /**
   * 사용할 인증 포털을 명시적으로 지정합니다.
   *   "kt"  → accounts.kt.com 통합 포털 (KT·SKT·LGU+ 전 통신사)
   *   "skt" → mpost.sktelecom.com SKT 전용 포털
   *   "lgu" → mpost.uplus.co.kr LGU+ 전용 포털
   * 생략하면 carrier 코드 기반으로 자동 선택됩니다.
   */
  portal: z.enum(PORTAL_ENUM).optional(),
});

const ConfirmBody = z.object({
  sessionId: z.string().uuid(),
  code: z.string().min(4).max(8),
});

// ---------------------------------------------------------------------------
// POST /v1/verify/carrier/request
// ---------------------------------------------------------------------------
router.post(
  "/v1/verify/carrier/request",
  requireApiKey("carrier"),
  async (req: ApiKeyRequest, res) => {
    const parsed = CarrierRequestBody.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message ?? "Invalid request" });
      return;
    }

    const { phone, carrier, name, birthdate, genderDigit, portal } = parsed.data;
    const sessionId = crypto.randomUUID();
    const expiresAt = new Date(Date.now() + 5 * 60 * 1000);

    await db.insert(verificationSessionsTable).values({
      id: sessionId,
      userId: req.apiUserId!,
      apiKeyId: req.apiKeyId,
      method: "carrier",
      status: "pending",
      phone,
      metadata: JSON.stringify({ carrier, phoneLast4: phone.slice(-4), name: name[0] + "***" }),
      expiresAt,
    });

    // Fire-and-forget: Playwright automation runs async.
    // onOtpDispatched is called when OTP SMS is triggered — persists awaiting_otp to DB.
    startCarrierVerification(
      sessionId,
      { phone, carrier, name, birthdate, genderDigit, portal },
      async (_sid) => {
        await db
          .update(verificationSessionsTable)
          .set({ status: "awaiting_otp" })
          .where(eq(verificationSessionsTable.id, _sid));
      },
    ).catch(async (err: unknown) => {
      const errMsg = err instanceof Error ? err.message : String(err);
      const code =
        (err as { code?: string })?.code ??
        (errMsg.includes("CAPTCHA") ? "CAPTCHA" : "AUTOMATION_ERROR");

      logger.error({ sessionId, carrier, code, errMsg }, "Carrier automation failed");

      stopCapture(sessionId, "인증 실패");

      await db
        .update(verificationSessionsTable)
        .set({ status: "failed", metadata: JSON.stringify({ error: code, detail: errMsg }) })
        .where(eq(verificationSessionsTable.id, sessionId))
        .catch(() => {});

      if (req.apiKeyId) await logUsage(req.apiUserId!, req.apiKeyId, "carrier", "failed").catch(() => {});
    });

    res.status(202).json({
      sessionId,
      expiresAt: expiresAt.toISOString(),
      message:
        "통신사 본인인증 진행 중. status 엔드포인트로 진행 상태를 확인하고 OTP를 수신하면 confirm을 호출하세요.",
    });
  },
);

// ---------------------------------------------------------------------------
// GET /v1/verify/carrier/status/:sessionId
// ---------------------------------------------------------------------------
router.get(
  "/v1/verify/carrier/status/:sessionId",
  requireApiKey("carrier"),
  async (req: ApiKeyRequest, res) => {
    const sessionId = String(req.params["sessionId"] ?? "");
    if (!sessionId.match(/^[0-9a-f-]{36}$/i)) {
      res.status(400).json({ error: "Invalid sessionId" });
      return;
    }

    const [dbSession] = await db
      .select()
      .from(verificationSessionsTable)
      .where(eq(verificationSessionsTable.id, sessionId))
      .limit(1);

    if (!dbSession) {
      res.status(404).json({ error: "Session not found" });
      return;
    }
    if (dbSession.userId !== req.apiUserId!) {
      res.status(403).json({ error: "Forbidden" });
      return;
    }

    const live = getLiveSession(sessionId);
    const isExpired = new Date() > new Date(dbSession.expiresAt);
    const meta = dbSession.metadata
      ? (JSON.parse(dbSession.metadata) as Record<string, string>)
      : {};

    // Status resolution (in-memory takes precedence for live sessions):
    // DB status "awaiting_otp" is persisted once OTP is sent (robust across polling).
    let status: string;
    if (live?.status === "awaiting_otp" || dbSession.status === "awaiting_otp") {
      status = "awaiting_otp";
    } else if (live?.status === "verified" || dbSession.status === "verified") {
      status = "verified";
    } else if (live?.status === "failed" || dbSession.status === "failed") {
      status = "failed";
    } else if (isExpired || dbSession.status === "expired") {
      status = "expired";
    } else {
      status = "pending"; // automation still in progress
    }

    res.json({
      sessionId,
      status,
      carrier: meta["carrier"] ?? null,
      expiresAt: dbSession.expiresAt,
      error: live?.error ?? meta["error"] ?? null,
    });
  },
);

// ---------------------------------------------------------------------------
// GET /v1/verify/carrier/screenshot/:sessionId
// Live screenshot of the in-progress automation (for the dashboard test panel).
// Returns the latest captured frame as a base64 data URL plus a progress label.
// Frames may contain PII, so the same ownership check as /status applies.
// ---------------------------------------------------------------------------
router.get(
  "/v1/verify/carrier/screenshot/:sessionId",
  requireApiKey("carrier"),
  async (req: ApiKeyRequest, res) => {
    const sessionId = String(req.params["sessionId"] ?? "");
    if (!sessionId.match(/^[0-9a-f-]{36}$/i)) {
      res.status(400).json({ error: "Invalid sessionId" });
      return;
    }

    const [dbSession] = await db
      .select()
      .from(verificationSessionsTable)
      .where(eq(verificationSessionsTable.id, sessionId))
      .limit(1);

    if (!dbSession) {
      res.status(404).json({ error: "Session not found" });
      return;
    }
    if (dbSession.userId !== req.apiUserId!) {
      res.status(403).json({ error: "Forbidden" });
      return;
    }

    // Frames contain user PII — never let a proxy or browser cache them.
    res.set("Cache-Control", "no-store");
    res.set("Pragma", "no-cache");

    const shot = getLatestShot(sessionId);
    res.json({
      sessionId,
      image: shot?.dataUrl ?? null,
      step: shot?.step ?? null,
      done: shot?.done ?? false,
      updatedAt: shot?.updatedAt ?? null,
    });
  },
);

// ---------------------------------------------------------------------------
// POST /v1/verify/carrier/confirm
// ---------------------------------------------------------------------------
router.post(
  "/v1/verify/carrier/confirm",
  requireApiKey("carrier"),
  async (req: ApiKeyRequest, res) => {
    const parsed = ConfirmBody.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message ?? "Invalid request" });
      return;
    }

    const { sessionId, code } = parsed.data;

    const [dbSession] = await db
      .select()
      .from(verificationSessionsTable)
      .where(eq(verificationSessionsTable.id, sessionId))
      .limit(1);

    if (!dbSession) {
      res.status(404).json({ error: "Session not found" });
      return;
    }
    if (dbSession.userId !== req.apiUserId!) {
      res.status(403).json({ error: "Forbidden" });
      return;
    }
    if (dbSession.status === "verified") {
      res.status(409).json({ error: "Session already verified" });
      return;
    }
    if (dbSession.status === "failed") {
      res.status(409).json({ error: "Session already failed" });
      return;
    }
    if (dbSession.status === "expired" || new Date() > new Date(dbSession.expiresAt)) {
      res.status(410).json({ error: "Session expired" });
      return;
    }

    let verified = false;
    let errorCode: string | null = null;
    let isAutomationError = false;

    try {
      const result = await confirmCarrierVerification(sessionId, code);
      verified = result.verified;
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      if (msg === "SESSION_NOT_FOUND") {
        // 인메모리 세션이 소실된 경우(서버 재기동 등) DB 상태를 failed로 마킹해
        // 해당 세션이 pending으로 영구 잔류하지 않도록 한다.
        await db
          .update(verificationSessionsTable)
          .set({ status: "failed", metadata: JSON.stringify({ error: "SESSION_LOST", detail: "Server restarted while session was in progress" }) })
          .where(and(eq(verificationSessionsTable.id, sessionId), eq(verificationSessionsTable.status, "pending")))
          .catch(() => {});
        if (req.apiKeyId) await logUsage(req.apiUserId!, req.apiKeyId, "carrier", "failed").catch(() => {});
        res.status(404).json({
          error: "Carrier session not found — server may have restarted. Please start a new verification session.",
          code: "SESSION_LOST",
        });
        return;
      }
      if (msg.startsWith("SESSION_INVALID_STATUS:")) {
        res.status(409).json({ error: "Session is not awaiting OTP confirmation" });
        return;
      }
      if (msg === "SESSION_EXPIRED") {
        res.status(410).json({ error: "Session expired" });
        return;
      }
      // Automation-level error (not OTP mismatch). confirmCarrierVerification
      // skips its own stopCapture when confirmOtp throws, so stop it here to
      // avoid the live capture leaking until session expiry.
      stopCapture(sessionId, "인증 실패");
      errorCode = msg;
      isAutomationError = true;
      verified = false;
    }

    const newStatus = verified ? "verified" : "failed";
    await db
      .update(verificationSessionsTable)
      .set({
        status: newStatus,
        metadata: JSON.stringify(
          verified
            ? {}
            : {
                error: isAutomationError ? "AUTOMATION_ERROR" : "otp_mismatch",
                detail: errorCode ?? undefined,
              },
        ),
        ...(verified ? { verifiedAt: new Date() } : {}),
      })
      .where(eq(verificationSessionsTable.id, sessionId));

    if (req.apiKeyId) await logUsage(req.apiUserId!, req.apiKeyId, "carrier", verified ? "success" : "failed");

    if (!verified) {
      if (isAutomationError) {
        res.status(500).json({
          error: "자동화 오류가 발생했습니다. 다시 시도하거나 관리자에게 문의하세요.",
          code: "AUTOMATION_ERROR",
        });
      } else {
        res.status(422).json({ error: "OTP 인증에 실패했습니다. 코드를 확인해주세요." });
      }
      return;
    }

    const verifiedAt = new Date().toISOString();

    // Build redirect URL if configured on this session
    let builtRedirectUrl: string | null = null;
    if (dbSession.redirectUrl) {
      const url = new URL(dbSession.redirectUrl);
      url.searchParams.set("verification_id", sessionId);
      url.searchParams.set("status", "verified");
      builtRedirectUrl = url.toString();
    }

    // Fire webhook if configured (fire-and-forget)
    if (dbSession.webhookUrl) {
      fireWebhook(dbSession.webhookUrl, {
        event: "identity_verification.verified",
        verification_id: sessionId,
        verified_at: verifiedAt,
        identity: {
          name:      dbSession.verifiedName      ?? null,
          phone:     dbSession.phone,
          carrier:   dbSession.verifiedCarrier   ?? null,
          birthdate: dbSession.verifiedBirthdate ?? null,
          gender:    dbSession.verifiedGender    ?? null,
        },
      }).catch(() => {});
    }

    res.json({
      sessionId,
      verified: true,
      verifiedAt,
      ...(builtRedirectUrl ? { redirectUrl: builtRedirectUrl } : {}),
    });
  },
);

export default router;
