/**
 * "네이버 본인인증" — 로그인용 네이버 앱과는 별도로 발급받은 전용 애플리케이션
 * (NAVER_IDVERIFY_CLIENT_ID/SECRET)을 사용하는 이름/전화번호/생년월일 검증 플로우.
 *
 * routes/naver.ts(간편인증 테스트 "네이버 로그인" 탭)와 동일한 OAuth 흐름을 그대로 따르되,
 * 로그인에 쓰는 NAVER_CLIENT_ID/SECRET을 재사용하지 않고 "네이버 본인인증" 전용으로
 * 네이버 개발자센터에 별도 등록한 애플리케이션 자격증명을 사용한다.
 * 참고: https://developers.naver.com/docs/login/profile/profile.md
 *
 * POST /v1/verify/naver-idverify/start          — 세션 생성 + 네이버 로그인 authorize URL 발급 (JWT 필요)
 * GET  /v1/verify/naver-idverify/callback       — 네이버 OAuth 콜백 (공개, state로 세션 조회)
 * GET  /v1/verify/naver-idverify/status/:sessionId — 세션 상태 폴링 (JWT 필요)
 */

import { Router, type Request } from "express";
import { z } from "zod";
import crypto from "crypto";
import { eq } from "drizzle-orm";
import { db, verificationSessionsTable } from "@workspace/db";
import { requireJwt, type AuthRequest } from "../middlewares/requireJwt";
import { logger } from "../lib/logger";

const router = Router();

const NAVER_IDVERIFY_CLIENT_ID = process.env.NAVER_IDVERIFY_CLIENT_ID;
const NAVER_IDVERIFY_CLIENT_SECRET = process.env.NAVER_IDVERIFY_CLIENT_SECRET;

// 네이버 개발자센터의 "네이버 본인인증" 앱 Callback URL에는 이 값과 정확히 일치하는
// 주소를 등록해야 한다 (운영은 /api 접두사가 붙는다 — prod-routing-api-server 참고).
const APP_DOMAIN = process.env.APP_DOMAIN ?? process.env.REPLIT_DEV_DOMAIN ?? "verifyme.kr";

const StartBody = z.object({
  name: z.string().min(1),
  phone: z.string().min(10).max(11),
  /** YYYYMMDD (8자리) */
  birthdate: z.string().regex(/^\d{8}$/),
});

function getCallbackUrl(req: Request): string {
  const prefix = req.originalUrl.startsWith("/api/") ? "/api" : "";
  return `https://${APP_DOMAIN}${prefix}/v1/verify/naver-idverify/callback`;
}

function normalizePhone(raw: string | undefined | null): string {
  return (raw ?? "").replace(/[^0-9]/g, "");
}

// ---------------------------------------------------------------------------
// POST /v1/verify/naver-idverify/start
// ---------------------------------------------------------------------------
router.post("/v1/verify/naver-idverify/start", requireJwt, async (req: AuthRequest, res) => {
  if (!NAVER_IDVERIFY_CLIENT_ID || !NAVER_IDVERIFY_CLIENT_SECRET) {
    res.status(503).json({
      error: "네이버 본인인증이 아직 설정되지 않았습니다 (NAVER_IDVERIFY_CLIENT_ID/SECRET 누락)",
    });
    return;
  }

  const parsed = StartBody.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message ?? "Invalid request" });
    return;
  }
  const { name, phone, birthdate } = parsed.data;

  const sessionId = crypto.randomUUID();
  const state = crypto.randomBytes(16).toString("hex");
  const expiresAt = new Date(Date.now() + 5 * 60 * 1000);

  await db.insert(verificationSessionsTable).values({
    id: sessionId,
    userId: req.userId!,
    method: "naver_idverify",
    status: "pending",
    phone: normalizePhone(phone),
    metadata: JSON.stringify({
      state,
      expectedName: name,
      expectedBirthdate: birthdate,
    }),
    expiresAt,
  });

  const callbackUrl = getCallbackUrl(req);
  const authUrl =
    "https://nid.naver.com/oauth2.0/authorize" +
    `?response_type=code` +
    `&client_id=${encodeURIComponent(NAVER_IDVERIFY_CLIENT_ID)}` +
    `&redirect_uri=${encodeURIComponent(callbackUrl)}` +
    `&state=${encodeURIComponent(state)}`;

  res.status(202).json({
    sessionId,
    authUrl,
    expiresAt: expiresAt.toISOString(),
  });
});

// ---------------------------------------------------------------------------
// GET /v1/verify/naver-idverify/callback  (공개 — 네이버가 브라우저를 리디렉션)
// ---------------------------------------------------------------------------
router.get("/v1/verify/naver-idverify/callback", async (req, res) => {
  const code = String(req.query["code"] ?? "");
  const state = String(req.query["state"] ?? "");
  const naverError = req.query["error"] as string | undefined;

  const redirectBase = "/dashboard?tab=easy-auth&method=naver_idverify";

  if (naverError || !code || !state) {
    res.redirect(`${redirectBase}&naver_result=error`);
    return;
  }

  const sessions = await db
    .select()
    .from(verificationSessionsTable)
    .where(eq(verificationSessionsTable.method, "naver_idverify"));

  const dbSession = sessions.find((s) => {
    if (!s.metadata) return false;
    try {
      return (JSON.parse(s.metadata) as { state?: string }).state === state;
    } catch {
      return false;
    }
  });

  if (!dbSession) {
    res.redirect(`${redirectBase}&naver_result=error&reason=session_not_found`);
    return;
  }

  if (new Date() > new Date(dbSession.expiresAt)) {
    await db
      .update(verificationSessionsTable)
      .set({ status: "expired" })
      .where(eq(verificationSessionsTable.id, dbSession.id))
      .catch(() => {});
    res.redirect(`${redirectBase}&naver_result=expired&sessionId=${dbSession.id}`);
    return;
  }

  const meta = JSON.parse(dbSession.metadata ?? "{}") as {
    state?: string;
    expectedName?: string;
    expectedBirthdate?: string;
  };

  try {
    const callbackUrl = getCallbackUrl(req);
    const tokenRes = await fetch(
      "https://nid.naver.com/oauth2.0/token" +
        `?grant_type=authorization_code` +
        `&client_id=${encodeURIComponent(NAVER_IDVERIFY_CLIENT_ID ?? "")}` +
        `&client_secret=${encodeURIComponent(NAVER_IDVERIFY_CLIENT_SECRET ?? "")}` +
        `&code=${encodeURIComponent(code)}` +
        `&state=${encodeURIComponent(state)}` +
        `&redirect_uri=${encodeURIComponent(callbackUrl)}`,
    );
    const tokenData = (await tokenRes.json()) as { access_token?: string; error?: string };
    if (!tokenData.access_token) {
      throw new Error(tokenData.error ?? "TOKEN_EXCHANGE_FAILED");
    }

    const profileRes = await fetch("https://openapi.naver.com/v1/nid/me", {
      headers: { Authorization: `Bearer ${tokenData.access_token}` },
    });
    const profileData = (await profileRes.json()) as {
      resultcode?: string;
      response?: {
        name?: string;
        mobile?: string;
        birthyear?: string;
        birthday?: string; // MM-DD
        nickname?: string;
        email?: string;
        profile_image?: string;
        gender?: string; // "M" | "F" | "U"
        age?: string; // "20-29" 형태의 범위
      };
    };

    if (profileData.resultcode !== "00" || !profileData.response) {
      throw new Error("PROFILE_FETCH_FAILED");
    }

    const p = profileData.response;
    const naverPhone = normalizePhone(p.mobile);
    const naverBirthdate =
      p.birthyear && p.birthday ? `${p.birthyear}${p.birthday.replace("-", "")}` : "";

    const nameMatch = !!p.name && p.name.trim() === (meta.expectedName ?? "").trim();
    const phoneMatch = naverPhone === dbSession.phone;
    const birthdateMatch = naverBirthdate === (meta.expectedBirthdate ?? "");
    const verified = nameMatch && phoneMatch && birthdateMatch;

    await db
      .update(verificationSessionsTable)
      .set({
        status: verified ? "verified" : "failed",
        verifiedAt: verified ? new Date() : undefined,
        verifiedName: p.name ?? null,
        verifiedBirthdate: naverBirthdate || null,
        metadata: JSON.stringify({
          ...meta,
          nameMatch,
          phoneMatch,
          birthdateMatch,
          error: verified ? undefined : "MISMATCH",
          profile: {
            nickname: p.nickname ?? null,
            email: p.email ?? null,
            profileImage: p.profile_image ?? null,
            gender: p.gender ?? null,
            age: p.age ?? null,
          },
        }),
      })
      .where(eq(verificationSessionsTable.id, dbSession.id));

    res.redirect(
      `${redirectBase}&naver_result=${verified ? "success" : "mismatch"}&sessionId=${dbSession.id}`,
    );
  } catch (err: unknown) {
    const errMsg = err instanceof Error ? err.message : String(err);
    logger.error({ sessionId: dbSession.id, errMsg }, "Naver 본인인증 OAuth callback failed");
    await db
      .update(verificationSessionsTable)
      .set({ status: "failed", metadata: JSON.stringify({ ...meta, error: "AUTOMATION_ERROR", detail: errMsg }) })
      .where(eq(verificationSessionsTable.id, dbSession.id))
      .catch(() => {});
    res.redirect(`${redirectBase}&naver_result=error&sessionId=${dbSession.id}`);
  }
});

// ---------------------------------------------------------------------------
// GET /v1/verify/naver-idverify/status/:sessionId
// ---------------------------------------------------------------------------
router.get("/v1/verify/naver-idverify/status/:sessionId", requireJwt, async (req: AuthRequest, res) => {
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
  if (dbSession.userId !== req.userId!) {
    res.status(403).json({ error: "Forbidden" });
    return;
  }

  const isExpired = new Date() > new Date(dbSession.expiresAt);
  const meta = dbSession.metadata ? (JSON.parse(dbSession.metadata) as Record<string, unknown>) : {};

  res.json({
    sessionId,
    status: isExpired && dbSession.status === "pending" ? "expired" : dbSession.status,
    name: dbSession.verifiedName ?? null,
    birthdate: dbSession.verifiedBirthdate ?? null,
    verifiedAt: dbSession.verifiedAt,
    error: (meta["error"] as string | undefined) ?? null,
    nameMatch: meta["nameMatch"] ?? null,
    phoneMatch: meta["phoneMatch"] ?? null,
    birthdateMatch: meta["birthdateMatch"] ?? null,
    profile: meta["profile"] ?? null,
  });
});

export default router;
