/**
 * 다날 휴대폰 본인인증 — 포트원(PortOne) V2 REST API 연동.
 *
 * 기존 통신사 자동화(Playwright)와 달리 다날 인증은 포트원 브라우저 SDK(@portone/browser-sdk)
 * 팝업/리다이렉트로 진행되는 공식 API 방식이다. 이 라우터는 세션 생성/조회는 API 키로 보호하고,
 * 최종 사용자 브라우저에서 직접 호출하는 호스티드 페이지용 엔드포인트(config/complete)는
 * 세션 id(capability) 기준으로 접근한다.
 *
 * POST /v1/verify/danal/request          — 세션 생성 (API 키 필요) → { sessionId, verificationUrl, expiresAt }
 * GET  /v1/verify/danal/status/:sessionId — 세션 상태 폴링 (API 키 필요)
 * GET  /v1/verify/danal/config/:sessionId — 호스티드 페이지 초기화용 공개 설정 (세션 id 기준, 공개)
 * POST /v1/verify/danal/complete/:sessionId — 호스티드 페이지가 SDK 완료 신호를 보내면 서버가 재검증
 *
 * 위조 방지: identityVerificationId는 브라우저(SDK)가 돌려준 값을 신뢰하지 않고, 서버가
 * sessionId로부터 결정론적으로 도출한 값만 사용해 GET /identity-verifications/{id}로
 * 포트원에 재조회한다. 클라이언트가 임의의 identityVerificationId를 제출해도 무시된다.
 */

import { Router } from "express";
import { db, verificationSessionsTable } from "@workspace/db";
import { eq } from "drizzle-orm";
import crypto from "crypto";
import { z } from "zod";
import { requireApiKey, logUsage, type ApiKeyRequest } from "../middlewares/requireApiKey";
import {
  getIdentityVerification,
  getPortoneV2ClientConfig,
  deriveIdentityVerificationId,
  normalizePortoneV2Carrier,
  normalizePortoneV2Gender,
} from "../lib/portone";
import { fireWebhook } from "../lib/webhook";
import { logger } from "../lib/logger";

const router = Router();

const APP_DOMAIN = process.env.APP_DOMAIN ?? process.env.REPLIT_DEV_DOMAIN ?? "verifyme.kr";

const SESSION_ID_RE = /^[0-9a-f-]{36}$/i;

function hostedVerificationUrl(id: string): string {
  return `https://${APP_DOMAIN}/verify/danal/${id}`;
}

// ---------------------------------------------------------------------------
// POST /v1/verify/danal/request
// ---------------------------------------------------------------------------
const RequestBody = z.object({
  redirect_url: z.string().url().optional(),
  webhook_url: z.string().url().optional(),
});

router.post(
  "/v1/verify/danal/request",
  requireApiKey("danal"),
  async (req: ApiKeyRequest, res) => {
    const parsed = RequestBody.safeParse(req.body ?? {});
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message ?? "Invalid request" });
      return;
    }

    try {
      getPortoneV2ClientConfig();
    } catch {
      res.status(503).json({
        error: "다날 본인인증이 아직 설정되지 않았습니다. 관리자에게 문의하세요.",
        code: "PORTONE_NOT_CONFIGURED",
      });
      return;
    }

    const { redirect_url, webhook_url } = parsed.data;
    const id = crypto.randomUUID();
    const now = new Date();
    const expiresAt = new Date(now.getTime() + 10 * 60 * 1000);

    await db.insert(verificationSessionsTable).values({
      id,
      userId: req.apiUserId!,
      apiKeyId: req.apiKeyId,
      method: "danal",
      status: "pending",
      // 다날은 포트원 팝업에서 통신사 선택부터 진행되므로 요청 시점엔 번호를 알 수 없다.
      // complete 단계에서 포트원 재조회 결과로 채워진다.
      phone: "",
      metadata: JSON.stringify({}),
      expiresAt,
      redirectUrl: redirect_url ?? null,
      webhookUrl: webhook_url ?? null,
    });

    res.status(201).json({
      id,
      sessionId: id,
      status: "pending",
      verification_url: hostedVerificationUrl(id),
      verificationUrl: hostedVerificationUrl(id),
      created_at: now.toISOString(),
      expires_at: expiresAt.toISOString(),
    });
  },
);

// ---------------------------------------------------------------------------
// GET /v1/verify/danal/status/:sessionId
// ---------------------------------------------------------------------------
router.get(
  "/v1/verify/danal/status/:sessionId",
  requireApiKey("danal"),
  async (req: ApiKeyRequest, res) => {
    const sessionId = String(req.params["sessionId"] ?? "");
    if (!SESSION_ID_RE.test(sessionId)) {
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

    const isExpired = session.status === "pending" && new Date() > new Date(session.expiresAt);
    const status = isExpired ? "expired" : session.status;
    const verified = status === "verified";

    res.json({
      sessionId: session.id,
      status,
      expiresAt: session.expiresAt,
      verifiedAt: session.verifiedAt?.toISOString() ?? null,
      ...(verified
        ? {
            name: session.verifiedName,
            phone: session.phone,
            carrier: session.verifiedCarrier,
            birthdate: session.verifiedBirthdate,
            gender: session.verifiedGender,
            ci: session.verifiedCi,
            di: session.verifiedDi,
          }
        : {}),
    });
  },
);

// ---------------------------------------------------------------------------
// GET /v1/verify/danal/config/:sessionId  — 호스티드 페이지 전용 (공개, 세션 id 기준)
// ---------------------------------------------------------------------------
router.get("/v1/verify/danal/config/:sessionId", async (req, res) => {
  const sessionId = String(req.params["sessionId"] ?? "");
  if (!SESSION_ID_RE.test(sessionId)) {
    res.status(400).json({ error: "Invalid sessionId" });
    return;
  }

  const [session] = await db
    .select()
    .from(verificationSessionsTable)
    .where(eq(verificationSessionsTable.id, sessionId))
    .limit(1);

  if (!session || session.method !== "danal") {
    res.status(404).json({ error: "인증 세션을 찾을 수 없습니다" });
    return;
  }

  const isExpired = new Date() > new Date(session.expiresAt);
  if (session.status !== "pending" || isExpired) {
    res.status(410).json({
      error:
        session.status === "verified"
          ? "이미 인증이 완료된 세션입니다"
          : "만료되었거나 더 이상 진행할 수 없는 세션입니다",
      status: isExpired ? "expired" : session.status,
    });
    return;
  }

  let clientConfig: { storeId: string; channelKey: string };
  try {
    clientConfig = getPortoneV2ClientConfig();
  } catch {
    res.status(503).json({ error: "다날 본인인증이 아직 설정되지 않았습니다." });
    return;
  }

  res.json({
    sessionId: session.id,
    storeId: clientConfig.storeId,
    channelKey: clientConfig.channelKey,
    identityVerificationId: deriveIdentityVerificationId(session.id),
    expiresAt: session.expiresAt,
  });
});

// ---------------------------------------------------------------------------
// POST /v1/verify/danal/complete/:sessionId  — 호스티드 페이지 전용 (공개, 세션 id 기준)
//
// 브라우저 SDK가 완료(또는 redirect 복귀) 신호를 보내면, 서버는 클라이언트가 제출한
// identityVerificationId를 신뢰하지 않고 sessionId로부터 다시 계산한 값으로만
// 포트원 서버에 재조회한다.
// ---------------------------------------------------------------------------
router.post("/v1/verify/danal/complete/:sessionId", async (req, res) => {
  const sessionId = String(req.params["sessionId"] ?? "");
  if (!SESSION_ID_RE.test(sessionId)) {
    res.status(400).json({ error: "Invalid sessionId" });
    return;
  }

  const [session] = await db
    .select()
    .from(verificationSessionsTable)
    .where(eq(verificationSessionsTable.id, sessionId))
    .limit(1);

  if (!session || session.method !== "danal") {
    res.status(404).json({ error: "인증 세션을 찾을 수 없습니다" });
    return;
  }
  if (session.status === "verified") {
    res.status(409).json({ error: "이미 인증이 완료된 세션입니다" });
    return;
  }
  if (session.status !== "pending" || new Date() > new Date(session.expiresAt)) {
    res.status(410).json({ error: "만료되었거나 더 이상 진행할 수 없는 세션입니다" });
    return;
  }

  const identityVerificationId = deriveIdentityVerificationId(sessionId);

  // 리다이렉트 방식에서는 포트원 쪽 상태 반영이 아주 짧게 지연될 수 있어 소규모 재시도를 둔다.
  let verification;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      verification = await getIdentityVerification(identityVerificationId);
      if (verification.status !== "READY") break;
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      if (msg === "PORTONE_CERTIFICATION_NOT_FOUND" && attempt < 2) {
        await new Promise((r) => setTimeout(r, 800));
        continue;
      }
      logger.error({ sessionId, err: msg }, "danal complete: PortOne V2 re-verification failed");
      res.status(502).json({
        error: "포트원 인증 결과를 확인할 수 없습니다. 잠시 후 다시 시도해주세요.",
        code: "PORTONE_VERIFY_FAILED",
      });
      return;
    }
    await new Promise((r) => setTimeout(r, 800));
  }

  if (verification && verification.status === "READY") {
    // 사용자가 아직 포트원 인증 창에서 인증을 진행 중인 상태다. 재시도 후에도 READY라면
    // 이는 "실패"가 아니라 "아직 완료되지 않음"이므로 세션을 failed로 확정하지 않고
    // 클라이언트가 다시 시도할 수 있도록 재시도 가능한 응답을 반환한다.
    res.status(425).json({
      error: "아직 본인인증이 진행 중입니다. 잠시 후 다시 시도해주세요.",
      code: "VERIFICATION_PENDING",
    });
    return;
  }

  if (!verification || verification.status !== "VERIFIED" || !verification.verifiedCustomer) {
    await db
      .update(verificationSessionsTable)
      .set({
        status: "failed",
        metadata: JSON.stringify({ error: "NOT_VERIFIED", failure: verification?.failure ?? null }),
        portoneImpUid: identityVerificationId,
      })
      .where(eq(verificationSessionsTable.id, sessionId));
    if (session.apiKeyId) {
      await logUsage(session.userId, session.apiKeyId, "danal", "failed").catch(() => {});
    }
    res.status(422).json({ error: "본인인증에 실패했습니다.", code: "NOT_VERIFIED" });
    return;
  }

  const customer = verification.verifiedCustomer;
  const verifiedAt = new Date();
  const birthdate = customer.birthDate ?? null;
  const gender = normalizePortoneV2Gender(customer.gender);
  const carrier = normalizePortoneV2Carrier(customer.operator);
  const phone = (customer.phoneNumber ?? "").replace(/[^0-9]/g, "");

  await db
    .update(verificationSessionsTable)
    .set({
      status: "verified",
      verifiedAt,
      phone: phone || session.phone,
      verifiedName: customer.name ?? null,
      verifiedCarrier: carrier,
      verifiedBirthdate: birthdate,
      verifiedGender: gender,
      verifiedCi: customer.ci ?? null,
      verifiedDi: customer.di ?? null,
      portoneImpUid: identityVerificationId,
      metadata: JSON.stringify({ foreigner: customer.isForeigner ?? false }),
    })
    .where(eq(verificationSessionsTable.id, sessionId));

  if (session.apiKeyId) {
    await logUsage(session.userId, session.apiKeyId, "danal", "success").catch(() => {});
  }

  let builtRedirectUrl: string | null = null;
  if (session.redirectUrl) {
    const url = new URL(session.redirectUrl);
    url.searchParams.set("verification_id", sessionId);
    url.searchParams.set("status", "verified");
    builtRedirectUrl = url.toString();
  }

  if (session.webhookUrl) {
    fireWebhook(session.webhookUrl, {
      event: "identity_verification.verified",
      verification_id: sessionId,
      verified_at: verifiedAt.toISOString(),
      identity: {
        name: customer.name ?? null,
        phone: phone || null,
        carrier,
        birthdate,
        gender,
        ci: customer.ci ?? null,
        di: customer.di ?? null,
      },
    }).catch(() => {});
  }

  res.json({
    id: sessionId,
    sessionId,
    status: "verified",
    verified: true,
    verified_at: verifiedAt.toISOString(),
    verifiedAt: verifiedAt.toISOString(),
    ...(builtRedirectUrl ? { redirect_url: builtRedirectUrl, redirectUrl: builtRedirectUrl } : {}),
  });
});

export default router;
