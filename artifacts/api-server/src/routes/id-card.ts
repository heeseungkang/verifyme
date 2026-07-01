/**
 * 주민등록증 본인확인 라우트
 *
 * POST /v1/verify/id-card/request   — 세션 생성 + 백그라운드 Playwright 자동화 시작
 * GET  /v1/verify/id-card/status/:sessionId — 결과 폴링
 *
 * 흐름:
 *   1. 고객 → POST /v1/verify/id-card/request { name, rrnFront, rrnBack, issueDate }
 *   2. 서버 → { sessionId, status: "pending" }
 *   3. 백그라운드: gov.kr 공동인증서 → 정보 입력 → 캡차 → 결과 파싱
 *   4. 고객 → GET /v1/verify/id-card/status/:sessionId → { status, verified, message }
 */

import { Router } from "express";
import { z } from "zod";
import { db, verificationSessionsTable } from "@workspace/db";
import { eq } from "drizzle-orm";
import crypto from "crypto";
import { requireApiKey, logUsage, type ApiKeyRequest } from "../middlewares/requireApiKey";
import { verifyIdCard } from "../lib/id-card-automation";
import { logger } from "../lib/logger";

const router = Router();

const SESSION_TTL_MS = 5 * 60 * 1000; // 5분

const IdCardRequestBody = z.object({
  name:      z.string().min(2).max(20),
  rrnFront:  z.string().length(6).regex(/^\d{6}$/, "주민번호 앞 6자리 숫자"),
  rrnBack:   z.string().length(7).regex(/^\d{7}$/, "주민번호 뒤 7자리 숫자"),
  issueDate: z.string().length(8).regex(/^\d{8}$/, "발급일자 YYYYMMDD 8자리 숫자"),
  /** 인증서 선택 목록에서 표시되는 이름 (기본: name과 동일) */
  certName: z.string().optional(),
});

// ---------------------------------------------------------------------------
// POST /v1/verify/id-card/request
// ---------------------------------------------------------------------------
router.post(
  "/v1/verify/id-card/request",
  requireApiKey("id-card"),
  async (req: ApiKeyRequest, res) => {
    const parsed = IdCardRequestBody.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message ?? "Invalid request" });
      return;
    }

    const { name, rrnFront, rrnBack, issueDate, certName } = parsed.data;
    const sessionId = crypto.randomUUID();
    const expiresAt = new Date(Date.now() + SESSION_TTL_MS);

    // 세션 생성 (주민번호는 앞 6자리만 metadata에 저장, 뒤는 제외)
    await db.insert(verificationSessionsTable).values({
      id:       sessionId,
      userId:   req.apiUserId!,
      apiKeyId: req.apiKeyId!,
      method:   "id-card",
      status:   "pending",
      phone:    name,   // phone 필드를 이름으로 활용
      metadata: JSON.stringify({ name, rrnFront, issueDate, step: "starting" }),
      expiresAt,
    });

    logger.info({ sessionId, name, issueDate }, "IdCard verification session created");

    // 백그라운드 자동화 시작 (응답 후 비동기 실행)
    const userId = req.apiUserId!;
    const apiKeyId = req.apiKeyId!;

    setImmediate(() => {
      void (async () => {
        try {
          const result = await verifyIdCard(
            { name, rrnFront, rrnBack, issueDate, certName },
            async (step) => {
              // 진행 단계 DB 업데이트
              try {
                const [session] = await db
                  .select()
                  .from(verificationSessionsTable)
                  .where(eq(verificationSessionsTable.id, sessionId))
                  .limit(1);
                if (session) {
                  const meta = session.metadata ? JSON.parse(session.metadata) : {};
                  await db
                    .update(verificationSessionsTable)
                    .set({ metadata: JSON.stringify({ ...meta, step }) })
                    .where(eq(verificationSessionsTable.id, sessionId));
                }
              } catch { /* ignore step update errors */ }
            },
          );

          // 성공 — DB 업데이트
          await db
            .update(verificationSessionsTable)
            .set({
              status:     result.verified ? "verified" : "failed",
              verifiedAt: result.verified ? new Date() : null,
              metadata:   JSON.stringify({
                name,
                rrnFront,
                issueDate,
                verified: result.verified,
                message:  result.message,
                step:     "done",
              }),
            })
            .where(eq(verificationSessionsTable.id, sessionId));

          await logUsage(userId, apiKeyId, "id-card", result.verified ? "success" : "failed").catch(() => {});
          logger.info({ sessionId, verified: result.verified, message: result.message }, "IdCard verification done");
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

          await logUsage(userId, apiKeyId, "id-card", "failed").catch(() => {});
        }
      })();
    });

    res.status(202).json({
      sessionId,
      status: "pending",
      expiresAt: expiresAt.toISOString(),
      message: "주민등록증 진위확인을 시작했습니다. /status 엔드포인트로 결과를 폴링하세요.",
    });
  },
);

// ---------------------------------------------------------------------------
// GET /v1/verify/id-card/status/:sessionId
// ---------------------------------------------------------------------------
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

    let meta: Record<string, unknown> = {};
    try { meta = JSON.parse(session.metadata ?? "{}"); } catch { /* ignore */ }

    res.json({
      sessionId,
      status,
      verified:   status === "verified" ? true : status === "failed" ? false : null,
      message:    (meta.message as string) ?? null,
      error:      (meta.error as string) ?? null,
      step:       (meta.step as string) ?? null,
      name:       (meta.name as string) ?? session.phone,
      expiresAt:  session.expiresAt,
      verifiedAt: session.verifiedAt ?? null,
    });
  },
);

export default router;
