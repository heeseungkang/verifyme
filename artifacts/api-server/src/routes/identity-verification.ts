/**
 * PortOne v2 호환 본인인증 API
 *
 * POST /v1/identity-verifications           — 인증 요청 생성
 * POST /v1/identity-verifications/:id/otp   — OTP 제출 (carrier confirm alias)
 * GET  /v1/identity-verifications/:id       — 인증 결과 조회
 * GET  /v1/identity-verifications/:id/redirect — redirect_url로 리다이렉트
 *
 * 타사(포트원 등)에서 이전하는 고객이 바로 사용할 수 있도록
 * 응답 필드 구조를 PortOne v2 identity verification API에 맞췄습니다.
 *
 * 인증 흐름:
 *   1. POST /v1/identity-verifications → { id, status: "pending" }
 *   2. 사용자 SMS 수신 → OTP 입력
 *   3. POST /v1/identity-verifications/:id/otp  { code } → { status: "verified", redirect_url? }
 *   4. (설정 시) webhook_url로 결과 자동 발송
 *   5. GET  /v1/identity-verifications/:id → { status, identity: { name, phone, ... } }
 */

import { Router } from "express";
import { z } from "zod";
import { db, verificationSessionsTable } from "@workspace/db";
import { eq } from "drizzle-orm";
import crypto from "crypto";
import { requireApiKey, logUsage, type ApiKeyRequest } from "../middlewares/requireApiKey";
import { isSafeRedirectUrl, isSafeWebhookUrl } from "../lib/ssrf";
import {
  startCarrierVerification,
  confirmCarrierVerification,
  getLiveSession,
} from "../lib/carriers/index";
import { stopCapture } from "../lib/carrier-shots";
import { fireWebhook } from "../lib/webhook";
import { logger } from "../lib/logger";

const router = Router();

const CARRIER_ENUM = ["kt", "skt", "lgu", "kt_mvno", "skt_mvno", "lgu_mvno"] as const;

/** YYMMDD + genderDigit → YYYY-MM-DD */
function normalizeBirthdate(yymmdd: string, genderDigit?: string): string {
  const century = genderDigit === "3" || genderDigit === "4" ? "20" : "19";
  return `${century}${yymmdd.slice(0, 2)}-${yymmdd.slice(2, 4)}-${yymmdd.slice(4, 6)}`;
}

function normalizeGender(genderDigit?: string): "male" | "female" | "unknown" {
  if (genderDigit === "1" || genderDigit === "3") return "male";
  if (genderDigit === "2" || genderDigit === "4") return "female";
  return "unknown";
}

/** Resolve status, accounting for wall-clock expiry */
function resolveStatus(
  dbStatus: string,
  liveStatus: string | undefined,
  expiresAt: Date,
): string {
  if (liveStatus === "awaiting_otp" || dbStatus === "awaiting_otp") return "awaiting_otp";
  if (liveStatus === "verified"     || dbStatus === "verified")     return "verified";
  if (liveStatus === "failed"       || dbStatus === "failed")       return "failed";
  if (dbStatus === "expired" || new Date() > expiresAt)            return "expired";
  return "pending";
}

// ---------------------------------------------------------------------------
// Request body schemas
// ---------------------------------------------------------------------------

const CreateBody = z.object({
  /** 휴대폰 번호 (010xxxxxxxx) */
  phone: z.string().min(10).max(11),
  /** 통신사 코드 */
  carrier: z.enum(CARRIER_ENUM),
  /** 이름 */
  name: z.string().min(1),
  /** 생년월일 YYMMDD (예: "900101") */
  birthdate: z.string().length(6),
  /**
   * 주민번호 뒷 첫 번째 자리 (성별 코드)
   * 1=남(~1999) 2=여(~1999) 3=남(2000~) 4=여(2000~)
   */
  gender_digit: z.string().length(1).regex(/^[1-4]$/).optional(),
  /**
   * 인증 완료 후 리다이렉트할 URL.
   * 완료 시 ?verification_id=...&status=verified 파라미터가 추가됩니다.
   */
  redirect_url: z.string().url().optional(),
  /**
   * 인증 완료 시 결과를 POST로 전달받을 URL (서버 간 통신).
   * 포트원의 웹훅과 동일한 역할입니다.
   */
  webhook_url: z.string().url().optional(),
});

const OtpBody = z.object({
  code: z.string().min(4).max(8),
});

// ---------------------------------------------------------------------------
// POST /v1/identity-verifications
// ---------------------------------------------------------------------------
router.post(
  "/v1/identity-verifications",
  requireApiKey("carrier"),
  async (req: ApiKeyRequest, res) => {
    const parsed = CreateBody.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message ?? "Invalid request" });
      return;
    }

    const {
      phone, carrier, name, birthdate, gender_digit,
      redirect_url, webhook_url,
    } = parsed.data;

    // SSRF / 오픈리다이렉트 방어: 이 시점에 외부 제공 URL을 검증하고,
    // 내부망/메타데이터를 가리키면 세션 생성 자체를 거부한다.
    if (redirect_url && !isSafeRedirectUrl(redirect_url)) {
      res.status(400).json({ error: "redirect_url must be a valid https URL" });
      return;
    }
    if (webhook_url && !(await isSafeWebhookUrl(webhook_url))) {
      res.status(400).json({ error: "webhook_url is not allowed (blocked internal/unsafe target)" });
      return;
    }

    const id = crypto.randomUUID();
    const now = new Date();
    const expiresAt = new Date(now.getTime() + 5 * 60 * 1000);

    await db.insert(verificationSessionsTable).values({
      id,
      userId: req.apiUserId!,
      apiKeyId: req.apiKeyId,
      method: "carrier",
      status: "pending",
      phone,
      metadata: JSON.stringify({
        carrier,
        phoneLast4: phone.slice(-4),
        name: name[0] + "***",
      }),
      expiresAt,
      verifiedName:      name,
      verifiedCarrier:   carrier,
      verifiedBirthdate: normalizeBirthdate(birthdate, gender_digit),
      verifiedGender:    normalizeGender(gender_digit),
      redirectUrl:  redirect_url  ?? null,
      webhookUrl:   webhook_url   ?? null,
    });

    startCarrierVerification(
      id,
      { phone, carrier, name, birthdate, genderDigit: gender_digit },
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

      logger.error({ id, carrier, code, errMsg }, "identity-verifications: automation failed");
      stopCapture(id, "인증 실패");

      await db
        .update(verificationSessionsTable)
        .set({
          status: "failed",
          metadata: JSON.stringify({ error: code, detail: errMsg }),
        })
        .where(eq(verificationSessionsTable.id, id))
        .catch(() => {});

      if (req.apiKeyId) {
        await logUsage(req.apiUserId!, req.apiKeyId, "carrier", "failed").catch(() => {});
      }
    });

    res.status(201).json({
      id,
      status: "pending",
      created_at: now.toISOString(),
      expires_at: expiresAt.toISOString(),
    });
  },
);

// ---------------------------------------------------------------------------
// POST /v1/identity-verifications/:id/otp  — OTP 제출
// ---------------------------------------------------------------------------
router.post(
  "/v1/identity-verifications/:id/otp",
  requireApiKey("carrier"),
  async (req: ApiKeyRequest, res) => {
    const id = String(req.params["id"] ?? "");
    if (!id.match(/^[0-9a-f-]{36}$/i)) {
      res.status(400).json({ error: "Invalid id" });
      return;
    }

    const parsed = OtpBody.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message ?? "Invalid request" });
      return;
    }

    const { code } = parsed.data;

    const [dbSession] = await db
      .select()
      .from(verificationSessionsTable)
      .where(eq(verificationSessionsTable.id, id))
      .limit(1);

    if (!dbSession) {
      res.status(404).json({ error: "Verification not found" });
      return;
    }
    if (dbSession.userId !== req.apiUserId!) {
      res.status(403).json({ error: "Forbidden" });
      return;
    }
    if (dbSession.status === "verified") {
      res.status(409).json({ error: "Already verified" });
      return;
    }
    if (dbSession.status === "failed") {
      res.status(409).json({ error: "Verification already failed" });
      return;
    }
    if (dbSession.status === "expired" || new Date() > new Date(dbSession.expiresAt)) {
      res.status(410).json({ error: "Verification expired" });
      return;
    }

    let verified = false;
    let errorCode: string | null = null;
    let isAutomationError = false;

    try {
      const result = await confirmCarrierVerification(id, code);
      verified = result.verified;
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      if (msg === "SESSION_NOT_FOUND") {
        res.status(404).json({
          error: "인증 세션을 찾을 수 없습니다. 서버가 재시작됐을 수 있습니다. 새 인증을 시작해주세요.",
        });
        return;
      }
      if (msg.startsWith("SESSION_INVALID_STATUS:")) {
        res.status(409).json({ error: "OTP 대기 상태가 아닙니다" });
        return;
      }
      if (msg === "SESSION_EXPIRED") {
        res.status(410).json({ error: "인증이 만료되었습니다" });
        return;
      }
      stopCapture(id, "인증 실패");
      errorCode = msg;
      isAutomationError = true;
    }

    const newStatus = verified ? "verified" : "failed";
    const verifiedAt = verified ? new Date() : undefined;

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
        ...(verifiedAt ? { verifiedAt } : {}),
      })
      .where(eq(verificationSessionsTable.id, id));

    if (req.apiKeyId) {
      await logUsage(req.apiUserId!, req.apiKeyId, "carrier", verified ? "success" : "failed");
    }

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

    // Build redirect URL with result params
    let builtRedirectUrl: string | null = null;
    if (dbSession.redirectUrl) {
      const url = new URL(dbSession.redirectUrl);
      url.searchParams.set("verification_id", id);
      url.searchParams.set("status", "verified");
      builtRedirectUrl = url.toString();
    }

    // Fire webhook (fire-and-forget)
    if (dbSession.webhookUrl) {
      fireWebhook(dbSession.webhookUrl, {
        event: "identity_verification.verified",
        verification_id: id,
        verified_at: verifiedAt!.toISOString(),
        identity: {
          name:      dbSession.verifiedName,
          phone:     dbSession.phone,
          carrier:   dbSession.verifiedCarrier,
          birthdate: dbSession.verifiedBirthdate,
          gender:    dbSession.verifiedGender,
        },
      }).catch(() => {});
    }

    res.json({
      id,
      status: "verified",
      verified_at: verifiedAt!.toISOString(),
      ...(builtRedirectUrl ? { redirect_url: builtRedirectUrl } : {}),
    });
  },
);

// ---------------------------------------------------------------------------
// GET /v1/identity-verifications/:id  — 인증 결과 조회
// ---------------------------------------------------------------------------
router.get(
  "/v1/identity-verifications/:id",
  requireApiKey("carrier"),
  async (req: ApiKeyRequest, res) => {
    const id = String(req.params["id"] ?? "");
    if (!id.match(/^[0-9a-f-]{36}$/i)) {
      res.status(400).json({ error: "Invalid id" });
      return;
    }

    const [session] = await db
      .select()
      .from(verificationSessionsTable)
      .where(eq(verificationSessionsTable.id, id))
      .limit(1);

    if (!session) {
      res.status(404).json({ error: "Verification not found" });
      return;
    }
    if (session.userId !== req.apiUserId!) {
      res.status(403).json({ error: "Forbidden" });
      return;
    }

    const live = getLiveSession(id);
    const status = resolveStatus(session.status, live?.status, new Date(session.expiresAt));
    const verified = status === "verified";

    res.json({
      id: session.id,
      status,
      created_at: session.createdAt.toISOString(),
      verified_at: session.verifiedAt?.toISOString() ?? null,
      expires_at: session.expiresAt.toISOString(),
      ...(verified
        ? {
            identity: {
              name:      session.verifiedName      ?? null,
              phone:     session.phone,
              carrier:   session.verifiedCarrier   ?? null,
              birthdate: session.verifiedBirthdate ?? null,
              gender:    session.verifiedGender    ?? null,
              ...(session.method === "danal"
                ? { ci: session.verifiedCi ?? null, di: session.verifiedDi ?? null }
                : {}),
            },
          }
        : {}),
      redirect_url: session.redirectUrl ?? null,
    });
  },
);

// ---------------------------------------------------------------------------
// GET /v1/identity-verifications/:id/redirect  — redirect_url로 리다이렉트
//
// 브라우저를 redirect_url로 보내면서 verification_id, status 파라미터를 추가합니다.
// 인증 완료 후 팝업/아이프레임에서 부모 페이지로 제어권을 넘길 때 사용합니다.
// ---------------------------------------------------------------------------
router.get(
  "/v1/identity-verifications/:id/redirect",
  requireApiKey("carrier"),
  async (req: ApiKeyRequest, res) => {
    const id = String(req.params["id"] ?? "");
    if (!id.match(/^[0-9a-f-]{36}$/i)) {
      res.status(400).json({ error: "Invalid id" });
      return;
    }

    const [session] = await db
      .select()
      .from(verificationSessionsTable)
      .where(eq(verificationSessionsTable.id, id))
      .limit(1);

    if (!session) {
      res.status(404).json({ error: "Verification not found" });
      return;
    }
    if (session.userId !== req.apiUserId!) {
      res.status(403).json({ error: "Forbidden" });
      return;
    }
    if (!session.redirectUrl) {
      res.status(400).json({
        error: "이 인증에는 redirect_url이 설정되지 않았습니다",
      });
      return;
    }

    if (!isSafeRedirectUrl(session.redirectUrl)) {
      res.status(403).json({ error: "redirect_url은 안전한 https URL이 아니어서 리다이렉트가 거부되었습니다" });
      return;
    }

    const live = getLiveSession(id);
    const status = resolveStatus(session.status, live?.status, new Date(session.expiresAt));

    const url = new URL(session.redirectUrl);
    url.searchParams.set("verification_id", id);
    url.searchParams.set("status", status);

    res.redirect(302, url.toString());
  },
);

export default router;
