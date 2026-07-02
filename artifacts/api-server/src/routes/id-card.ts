/**
 * 주민등록증 본인확인 라우트 — 금융인증서(개인용) 방식
 *
 * ── 설정 (최초 1회) ──────────────────────────────────────────────────────
 * POST /v1/verify/id-card/setup/request
 *   → gov.kr 접속 + 정보 입력 + "다음부터 생략" 체크 + SMS 발송
 *   ← { status: "awaiting_sms", message: "SMS OTP를 confirm 엔드포인트로 입력하세요" }
 *
 * POST /v1/verify/id-card/setup/confirm  { code: "110760" }
 *   → OTP 입력 + PIN(FINAUTH_PIN) 2회 입력 → 프로필 저장
 *   ← { status: "complete" }
 *
 * ── 진위확인 ─────────────────────────────────────────────────────────────
 * POST /v1/verify/id-card/request  { name, rrnFront, rrnBack, issueDate }
 *   → PIN만 입력 → 폼 작성 → 캡차 → 결과 파싱 (비동기)
 *   ← { sessionId, status: "pending" }
 *
 * GET  /v1/verify/id-card/status/:sessionId
 *   ← { status, verified, message, step, ... }
 */

import { Router } from "express";
import { z } from "zod";
import { db, verificationSessionsTable } from "@workspace/db";
import { eq } from "drizzle-orm";
import crypto from "crypto";
import { requireApiKey, requireAdmin, logUsage, type ApiKeyRequest } from "../middlewares/requireApiKey";
import {
  verifyIdCard,
  verifyIdCardWithSharedCert,
  setupRequest,
  setupConfirm,
  completeManualSetup,
  resetSetup,
  getSetupSessionStatus,
  isProfileSetup,
  extractScreenCode,
  setIdCardMethodPref,
  getIdCardMethodPref,
  getEffectiveIdCardMethod,
  isSharedCertAvailable,
} from "../lib/id-card-automation";
import { getLatestShot, stopCapture } from "../lib/carrier-shots";
import { logger } from "../lib/logger";

const router = Router();
const SESSION_TTL_MS = 5 * 60 * 1000; // 5분

// ---------------------------------------------------------------------------
// Schemas
// ---------------------------------------------------------------------------
const IdCardRequestBody = z.object({
  name:      z.string().min(2).max(20),
  rrnFront:  z.string().length(6).regex(/^\d{6}$/, "주민번호 앞 6자리 숫자"),
  rrnBack:   z.string().length(7).regex(/^\d{7}$/, "주민번호 뒤 7자리 숫자"),
  issueDate: z.string().length(8).regex(/^\d{8}$/, "발급일자 YYYYMMDD 8자리 숫자"),
});

const SetupConfirmBody = z.object({
  code: z.string().min(4).max(8).regex(/^\d+$/, "OTP는 숫자만 입력"),
});

const SetupRequestBody = z.object({
  force: z.boolean().optional().default(false),
});

// ---------------------------------------------------------------------------
// 공통 step 업데이트 헬퍼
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
// GET /v1/verify/id-card/setup/status — 등록 상태 + 설정된 신원 조회
// ===========================================================================
router.get(
  "/v1/verify/id-card/setup/status",
  requireApiKey("id-card"),
  requireAdmin,
  (_req: ApiKeyRequest, res) => {
    res.json({
      isSetup:             isProfileSetup(),
      sessionActive:       getSetupSessionStatus() === "active",
      phone:               process.env.FINAUTH_PHONE ?? null,
      name:                process.env.FINAUTH_NAME ?? null,
      birthdate:           process.env.FINAUTH_BIRTHDATE ?? null,
      method:              getEffectiveIdCardMethod(),
      methodPref:          getIdCardMethodPref(),
      sharedCertAvailable: isSharedCertAvailable(),
    });
  },
);

// ===========================================================================
// POST /v1/verify/id-card/set-method — 인증 방식 전환 (admin 전용)
// ===========================================================================
router.post(
  "/v1/verify/id-card/set-method",
  requireApiKey("id-card"),
  requireAdmin,
  (req: ApiKeyRequest, res) => {
    const body = req.body as { method?: string };
    const allowed = ["shared-cert", "financial-cert", "auto"] as const;
    type Pref = typeof allowed[number];
    if (!body.method || !allowed.includes(body.method as Pref)) {
      res.status(400).json({ error: `method는 ${allowed.join(" | ")} 중 하나여야 합니다` });
      return;
    }
    setIdCardMethodPref(body.method as Pref);
    res.json({
      method:              getEffectiveIdCardMethod(),
      methodPref:          getIdCardMethodPref(),
      sharedCertAvailable: isSharedCertAvailable(),
    });
  },
);

// ===========================================================================
// POST /v1/verify/id-card/setup/request — 금융인증서 최초 등록 요청
// ===========================================================================
router.post(
  "/v1/verify/id-card/setup/request",
  requireApiKey("id-card"),
  requireAdmin,
  async (req: ApiKeyRequest, res) => {
    const phone = process.env.FINAUTH_PHONE ?? null;
    const body = SetupRequestBody.safeParse(req.body);
    const force = body.success ? body.data.force : false;

    // force=true: 기존 프로필 삭제 후 재등록
    if (force && isProfileSetup()) {
      try {
        await resetSetup();
        logger.info("id-card setup: force 플래그로 기존 프로필 삭제 완료");
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : String(err);
        logger.error({ err: msg }, "id-card setup: 프로필 리셋 실패");
        res.status(500).json({ error: `프로필 리셋 실패: ${msg}` });
        return;
      }
    }

    // force 없이 이미 등록된 경우
    if (isProfileSetup()) {
      res.json({
        status:  "already_setup",
        phone,
        message: "금융인증서가 이미 등록되어 있습니다. 재등록하려면 force: true 를 전달하세요.",
      });
      return;
    }

    if (getSetupSessionStatus() === "active") {
      res.json({
        status:  "awaiting_sms",
        phone,
        message: "이미 진행 중인 설정 세션이 있습니다. POST /v1/verify/id-card/setup/confirm 으로 OTP를 입력하세요.",
      });
      return;
    }

    try {
      await setupRequest();
      res.json({
        status:  "awaiting_sms",
        phone,
        message: `FINAUTH_PHONE(${phone ?? "미설정"})으로 SMS OTP가 발송됐습니다. POST /v1/verify/id-card/setup/confirm { "code": "XXXXXX" } 으로 입력하세요.`,
      });
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      logger.error({ err: msg }, "id-card setup/request 실패");
      res.status(500).json({ error: msg });
    }
  },
);

// ===========================================================================
// POST /v1/verify/id-card/setup/confirm — SMS OTP 제출 + PIN 설정
// ===========================================================================
router.post(
  "/v1/verify/id-card/setup/confirm",
  requireApiKey("id-card"),
  requireAdmin,
  async (req: ApiKeyRequest, res) => {
    const parsed = SetupConfirmBody.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message ?? "Invalid request" });
      return;
    }

    try {
      await setupConfirm(parsed.data.code);
      res.json({ status: "complete", message: "금융인증서 등록 완료. 이제 /request 엔드포인트로 진위확인을 할 수 있습니다." });
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      logger.error({ err: msg }, "id-card setup/confirm 실패");
      res.status(500).json({ error: msg });
    }
  },
);

// ===========================================================================
// GET /v1/verify/id-card/setup/screen-ocr — 현재 화면 스크린샷 + 인증번호 OCR
// ===========================================================================
router.get(
  "/v1/verify/id-card/setup/screen-ocr",
  requireApiKey("id-card"),
  requireAdmin,
  async (_req: ApiKeyRequest, res) => {
    if (getSetupSessionStatus() !== "active") {
      res.json({ code: null, reason: "활성 세션 없음" });
      return;
    }
    try {
      const result = await extractScreenCode();
      res.json(result);
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      logger.error({ err: msg }, "screen-ocr 실패");
      res.status(500).json({ code: null, reason: msg });
    }
  },
);

// ===========================================================================
// POST /v1/verify/id-card/setup/complete-manual — VNC에서 직접 PIN 입력 완료 처리
// ===========================================================================
router.post(
  "/v1/verify/id-card/setup/complete-manual",
  requireApiKey("id-card"),
  requireAdmin,
  async (_req: ApiKeyRequest, res) => {
    try {
      await completeManualSetup();
      res.json({ status: "complete", message: "금융인증서 수동 완료 처리됨. 이제 /request 엔드포인트로 진위확인을 할 수 있습니다." });
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      logger.error({ err: msg }, "id-card setup/complete-manual 실패");
      res.status(500).json({ error: msg });
    }
  },
);

// ===========================================================================
// POST /v1/verify/id-card/request — 주민등록증 진위확인
// ===========================================================================
router.post(
  "/v1/verify/id-card/request",
  requireApiKey("id-card"),
  async (req: ApiKeyRequest, res) => {
    const parsed = IdCardRequestBody.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message ?? "Invalid request" });
      return;
    }

    const { name, rrnFront, rrnBack, issueDate } = parsed.data;
    const sessionId = crypto.randomUUID();
    const expiresAt = new Date(Date.now() + SESSION_TTL_MS);

    await db.insert(verificationSessionsTable).values({
      id:       sessionId,
      userId:   req.apiUserId!,
      apiKeyId: req.apiKeyId!,
      method:   "id-card",
      status:   "pending",
      phone:    name,
      metadata: JSON.stringify({ name, rrnFront, issueDate, step: "starting" }),
      expiresAt,
    });

    logger.info({ sessionId, name, issueDate }, "IdCard verification session created");

    const userId   = req.apiUserId!;
    const apiKeyId = req.apiKeyId!;

    setImmediate(() => {
      void (async () => {
        try {
          const effectiveMethod = getEffectiveIdCardMethod();
          logger.info({ sessionId, effectiveMethod }, "IdCard verification method selected");

          const result = effectiveMethod === "shared-cert"
            ? await verifyIdCardWithSharedCert(
                { name, rrnFront, rrnBack, issueDate },
                (step) => { void updateStep(sessionId, step); },
                sessionId,
              )
            : await verifyIdCard(
                { name, rrnFront, rrnBack, issueDate },
                (step) => { void updateStep(sessionId, step); },
                sessionId,
              );

          await db
            .update(verificationSessionsTable)
            .set({
              status:     result.verified ? "verified" : "failed",
              verifiedAt: result.verified ? new Date() : null,
              metadata:   JSON.stringify({ name, rrnFront, issueDate, verified: result.verified, message: result.message, step: "done" }),
            })
            .where(eq(verificationSessionsTable.id, sessionId));

          await logUsage(userId, apiKeyId, "id-card", result.verified ? "success" : "failed").catch(() => {});
          logger.info({ sessionId, verified: result.verified }, "IdCard verification done");
        } catch (err: unknown) {
          const errMsg = err instanceof Error ? err.message : String(err);
          logger.error({ sessionId, err: errMsg }, "IdCard verification failed");

          await db
            .update(verificationSessionsTable)
            .set({
              status:   "failed",
              metadata: JSON.stringify({ name, rrnFront, issueDate, error: errMsg, step: "error" }),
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
      message:   "주민등록증 진위확인을 시작했습니다. GET /v1/verify/id-card/status/:sessionId 로 결과를 폴링하세요.",
    });
  },
);

// ===========================================================================
// GET /v1/verify/id-card/screenshot/:sessionId
// 실시간 자동화 스크린샷 — 대시보드 디버깅용
// ===========================================================================
router.get(
  "/v1/verify/id-card/screenshot/:sessionId",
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
    res.set("Pragma", "no-cache");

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
// GET /v1/verify/id-card/status/:sessionId
// ===========================================================================
router.get(
  "/v1/verify/id-card/status/:sessionId",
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
      verified:   status === "verified" ? true : status === "failed" ? false : null,
      message:    (meta.message as string) ?? null,
      error:      (meta.error  as string) ?? null,
      step:       (meta.step   as string) ?? null,
      name:       (meta.name   as string) ?? session.phone,
      expiresAt:  session.expiresAt,
      verifiedAt: session.verifiedAt ?? null,
    });
  },
);

export default router;
