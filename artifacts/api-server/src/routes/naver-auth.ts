/**
 * "네이버로 로그인/회원가입" — 사이트 인증 수단으로서의 네이버 소셜 로그인.
 *
 * routes/naver.ts(대시보드 간편인증 "검증" 전용)와는 별개의 기능이다.
 * 이 라우트는 실제 계정 로그인/가입(JWT 세션 발급)을 담당한다.
 *
 * GET /v1/auth/naver/start     — 공개. 네이버 authorize URL로 리디렉션 (state는 서명된 JWT, 서버에 저장하지 않음)
 * GET /v1/auth/naver/callback  — 공개. code 교환 → 프로필 조회 → 계정 조회/생성 → JWT 발급 → 프론트로 리디렉션
 */

import { Router, type Request } from "express";
import { eq } from "drizzle-orm";
import { db, usersTable } from "@workspace/db";
import { signToken, signStatePayload, verifyStatePayload } from "../lib/jwt";
import { logger } from "../lib/logger";

const router = Router();

const NAVER_CLIENT_ID = process.env.NAVER_CLIENT_ID;
const NAVER_CLIENT_SECRET = process.env.NAVER_CLIENT_SECRET;

// routes/naver.ts와 동일한 방식: Vite dev proxy를 거치면 원래 host가 유실되므로 고정 도메인 사용
const APP_DOMAIN = process.env.APP_DOMAIN ?? process.env.REPLIT_DEV_DOMAIN ?? "verifyme.kr";

function getCallbackUrl(req: Request): string {
  const prefix = req.originalUrl.startsWith("/api/") ? "/api" : "";
  return `https://${APP_DOMAIN}${prefix}/v1/auth/naver/callback`;
}

interface NaverStatePayload {
  purpose: "naver_login";
  nonce: string;
}

// ---------------------------------------------------------------------------
// GET /v1/auth/naver/start  (공개 — 로그인 전 상태이므로 인증 불필요)
// ---------------------------------------------------------------------------
router.get("/v1/auth/naver/start", (req, res) => {
  if (!NAVER_CLIENT_ID || !NAVER_CLIENT_SECRET) {
    res.status(503).json({ error: "네이버 로그인이 아직 설정되지 않았습니다 (NAVER_CLIENT_ID/SECRET 누락)" });
    return;
  }

  const state = signStatePayload(
    { purpose: "naver_login", nonce: Math.random().toString(36).slice(2) } satisfies NaverStatePayload,
    "10m",
  );

  const callbackUrl = getCallbackUrl(req);
  const authUrl =
    "https://nid.naver.com/oauth2.0/authorize" +
    `?response_type=code` +
    `&client_id=${encodeURIComponent(NAVER_CLIENT_ID)}` +
    `&redirect_uri=${encodeURIComponent(callbackUrl)}` +
    `&state=${encodeURIComponent(state)}`;

  res.redirect(authUrl);
});

// ---------------------------------------------------------------------------
// GET /v1/auth/naver/callback  (공개 — 네이버가 브라우저를 리디렉션)
// ---------------------------------------------------------------------------
router.get("/v1/auth/naver/callback", async (req, res) => {
  const code = String(req.query["code"] ?? "");
  const state = String(req.query["state"] ?? "");
  const naverError = req.query["error"] as string | undefined;

  const redirectFail = (reason: string) => res.redirect(`/login?naver_error=${encodeURIComponent(reason)}`);

  if (naverError || !code || !state) {
    redirectFail(naverError ?? "missing_code");
    return;
  }

  let statePayload: NaverStatePayload;
  try {
    statePayload = verifyStatePayload<NaverStatePayload>(state);
    if (statePayload.purpose !== "naver_login") throw new Error("bad_purpose");
  } catch {
    redirectFail("invalid_state");
    return;
  }

  try {
    const callbackUrl = getCallbackUrl(req);
    const tokenRes = await fetch(
      "https://nid.naver.com/oauth2.0/token" +
        `?grant_type=authorization_code` +
        `&client_id=${encodeURIComponent(NAVER_CLIENT_ID ?? "")}` +
        `&client_secret=${encodeURIComponent(NAVER_CLIENT_SECRET ?? "")}` +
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
        id?: string;
        email?: string;
        name?: string;
        nickname?: string;
        gender?: string; // "M" | "F" | "U"
        birthday?: string; // MM-DD
        birthyear?: string; // YYYY
        mobile?: string;
        profile_image?: string;
      };
    };

    if (profileData.resultcode !== "00" || !profileData.response?.id) {
      throw new Error("PROFILE_FETCH_FAILED");
    }

    const p = profileData.response;
    const naverId = p.id!;
    const naverProfileFields = {
      naverNickname: p.nickname ?? null,
      naverGender: p.gender ?? null,
      naverBirthday: p.birthday ?? null,
      naverBirthyear: p.birthyear ?? null,
      naverMobile: p.mobile ?? null,
      naverProfileImage: p.profile_image ?? null,
    };

    // 1) 이미 네이버로 연동된 계정이 있으면 그대로 로그인 (프로필은 매번 최신값으로 갱신)
    let [user] = await db.select().from(usersTable).where(eq(usersTable.naverId, naverId)).limit(1);

    if (user) {
      const [updated] = await db
        .update(usersTable)
        .set(naverProfileFields)
        .where(eq(usersTable.id, user.id))
        .returning();
      user = updated;
    } else {
      // 2) 같은 이메일의 기존(이메일/비번) 계정이 있으면 자동 연동하지 않고 안내만 한다
      //    (네이버 측 이메일 검증 여부를 신뢰할 수 없어 계정 탈취 방지 차원에서 자동 연동 금지)
      if (p.email) {
        const [existingByEmail] = await db
          .select({ id: usersTable.id })
          .from(usersTable)
          .where(eq(usersTable.email, p.email.toLowerCase()))
          .limit(1);
        if (existingByEmail) {
          redirectFail("email_exists");
          return;
        }
      }

      // 3) 신규 가입 (비밀번호 없음)
      const email = p.email?.toLowerCase() ?? `naver_${naverId}@users.verifyme.kr`;
      const [created] = await db
        .insert(usersTable)
        .values({
          email,
          passwordHash: null,
          name: p.name || p.nickname || "네이버 사용자",
          company: "",
          planId: "starter",
          naverId,
          ...naverProfileFields,
        })
        .returning();
      user = created;
      logger.info({ userId: user.id }, "네이버 로그인으로 신규 계정 생성");
    }

    const token = signToken({ userId: user.id, email: user.email, tokenVersion: user.tokenVersion ?? 0 });
    res.redirect(`/login?naver_token=${encodeURIComponent(token)}`);
  } catch (err: unknown) {
    const errMsg = err instanceof Error ? err.message : String(err);
    logger.error({ errMsg }, "네이버 로그인 콜백 실패");
    redirectFail("server_error");
  }
});

export default router;
