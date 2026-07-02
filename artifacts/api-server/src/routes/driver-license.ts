/**
 * 운전면허증 진위확인 라우트
 *
 * POST /v1/verify/driver-license
 *   { name, rrnFront, rrnBack, licenseNumber, serialNumber }
 *   ← { sessionId, status: "pending" }
 *
 * GET  /v1/verify/driver-license/status/:sessionId
 *   ← { status, verified, message, step, ... }
 *
 * GET  /v1/verify/driver-license/screenshot/:sessionId
 *   ← { image, step, done }
 */

import { Router } from "express";
import { z } from "zod";
import { db, verificationSessionsTable } from "@workspace/db";
import { eq } from "drizzle-orm";
import crypto from "crypto";
import {
  requireApiKey,
  logUsage,
  type ApiKeyRequest,
} from "../middlewares/requireApiKey";
import { verifyDriverLicense } from "../lib/driver-license-automation";
import { getLatestShot, stopCapture } from "../lib/carrier-shots";
import { logger } from "../lib/logger";

const router = Router();
const SESSION_TTL_MS = 5 * 60 * 1000; // 5분

// ---------------------------------------------------------------------------
// Schema
// ---------------------------------------------------------------------------
const DriverLicenseRequestBody = z.object({
  name:          z.string().min(2).max(20),
  rrnFront:      z.string().length(6).regex(/^\d{6}$/, "주민번호 앞 6자리 숫자"),
  rrnBack:       z.string().length(7).regex(/^\d{7}$/, "주민번호 뒤 7자리 숫자"),
  licenseNumber: z.string().min(5).max(20),
  serialNumber:  z.string().min(2).max(10),
});

// ---------------------------------------------------------------------------
// 공통 step 업데이트
// ---------------------------------------------------------------------------
async function updateStep(sessionId: string, step: string): Promise<void> {
  try {
    const [s] = await db
      .select()
      .from(verificationSessionsTable)
      .where(eq(verificationSessionsTable.id, sessionId))
      .limit(1);
    if (s) {
      const meta = s.metadata ? JSON.parse(s.metadata) : {};
      await db
        .update(verificationSessionsTable)
        .set({ metadata: JSON.stringify({ ...meta, step }) })
        .where(eq(verificationSessionsTable.id, sessionId));
    }
  } catch { /* ignore */ }
}

// ===========================================================================
// POST /v1/verify/driver-license — 운전면허증 진위확인 요청
// ===========================================================================
router.post(
  "/v1/verify/driver-license",
  requireApiKey("id-card"),
  async (req: ApiKeyRequest, res) => {
    const parsed = DriverLicenseRequestBody.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message ?? "Invalid request" });
      return;
    }

    const { name, rrnFront, rrnBack, licenseNumber, serialNumber } = parsed.data;
    const sessionId = crypto.randomUUID();
    const expiresAt = new Date(Date.now() + SESSION_TTL_MS);

    await db.insert(verificationSessionsTable).values({
      id:       sessionId,
      userId:   req.apiUserId!,
      apiKeyId: req.apiKeyId!,
      method:   "driver-license",
      status:   "pending",
      phone:    name,
      metadata: JSON.stringify({ name, rrnFront, licenseNumber, serialNumber, step: "starting" }),
      expiresAt,
    });

    logger.info({ sessionId, name, licenseNumber }, "DriverLicense verification session created");

    const userId   = req.apiUserId!;
    const apiKeyId = req.apiKeyId!;

    setImmediate(() => {
      void (async () => {
        try {
          const result = await verifyDriverLicense(
            { name, rrnFront, rrnBack, licenseNumber, serialNumber },
            (step) => { void updateStep(sessionId, step); },
            sessionId,
          );

          await db
            .update(verificationSessionsTable)
            .set({
              status:     result.verified ? "verified" : "failed",
              verifiedAt: result.verified ? new Date() : null,
              metadata:   JSON.stringify({
                name, rrnFront, licenseNumber, serialNumber,
                verified: result.verified, message: result.message, step: "done",
              }),
            })
            .where(eq(verificationSessionsTable.id, sessionId));

          await logUsage(userId, apiKeyId, "id-card", result.verified ? "success" : "failed").catch(() => {});
          logger.info({ sessionId, verified: result.verified }, "DriverLicense verification done");
        } catch (err: unknown) {
          const errMsg = err instanceof Error ? err.message : String(err);
          logger.error({ sessionId, err: errMsg }, "DriverLicense verification failed");

          await db
            .update(verificationSessionsTable)
            .set({
              status:   "failed",
              metadata: JSON.stringify({ name, rrnFront, licenseNumber, serialNumber, error: errMsg, step: "error" }),
            })
            .where(eq(verificationSessionsTable.id, sessionId))
            .catch(() => {});

          stopCapture(sessionId, "오류");
          await logUsage(userId, apiKeyId, "id-card", "failed").catch(() => {});
        }
      })();
    });

    res.status(202).json({
      sessionId,
      status:    "pending",
      expiresAt: expiresAt.toISOString(),
      message:   "운전면허증 진위확인을 시작했습니다. GET /v1/verify/driver-license/status/:sessionId 로 결과를 폴링하세요.",
    });
  },
);

// ===========================================================================
// GET /v1/verify/driver-license/screenshot/:sessionId
// ===========================================================================
router.get(
  "/v1/verify/driver-license/screenshot/:sessionId",
  requireApiKey("id-card"),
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

    if (!dbSession) { res.status(404).json({ error: "Session not found" }); return; }
    if (dbSession.userId !== req.apiUserId!) { res.status(403).json({ error: "Forbidden" }); return; }

    res.set("Cache-Control", "no-store");
    const shot = getLatestShot(sessionId);
    res.json({
      sessionId,
      image:     shot?.dataUrl ?? null,
      step:      shot?.step ?? null,
      done:      shot?.done ?? false,
      updatedAt: shot?.updatedAt ?? null,
    });
  },
);

// ===========================================================================
// GET /v1/verify/driver-license/status/:sessionId
// ===========================================================================
router.get(
  "/v1/verify/driver-license/status/:sessionId",
  requireApiKey("id-card"),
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

    if (!session) { res.status(404).json({ error: "Session not found" }); return; }
    if (session.userId !== req.apiUserId!) { res.status(403).json({ error: "Forbidden" }); return; }

    const isExpired = new Date() > new Date(session.expiresAt);
    let status = session.status as string;
    if (status === "pending" && isExpired) status = "expired";

    let meta: Record<string, unknown> = {};
    try { meta = JSON.parse(session.metadata ?? "{}"); } catch { /* ignore */ }

    res.json({
      sessionId,
      status,
      verified:      status === "verified" ? true : status === "failed" ? false : null,
      message:       (meta.message as string) ?? null,
      error:         (meta.error  as string) ?? null,
      step:          (meta.step   as string) ?? null,
      name:          (meta.name   as string) ?? session.phone,
      licenseNumber: (meta.licenseNumber as string) ?? null,
      expiresAt:     session.expiresAt,
      verifiedAt:    session.verifiedAt ?? null,
    });
  },
);

export default router;
