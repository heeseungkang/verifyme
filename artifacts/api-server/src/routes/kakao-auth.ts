/**
 * "카카오로 로그인/회원가입" — 사이트 인증 수단으로서의 카카오 소셜 로그인.
 *
 * routes/kakao.ts(대시보드 간편인증 "검증" 전용)와는 별개의 기능이다.
 * 이 라우트는 실제 계정 로그인/가입(JWT 세션 발급)을 담당한다.
 *
 * GET /v1/auth/kakao/start     — 공개. 카카오 authorize URL로 리디렉션 (state는 서명된 JWT, 서버에 저장하지 않음)
 * GET /v1/auth/kakao/callback  — 공개. code 교환 → 프로필 조회 → 계정 조회/생성 → JWT 발급 → 프론트로 리디렉션
 */

import { Router, type Request } from "express";
import { eq } from "drizzle-orm";
import { db, usersTable } from "@workspace/db";
import { signToken, signStatePayload, verifyStatePayload } from "../lib/jwt";
import { logger } from "../lib/logger";

const router = Router();

const KAKAO_CLIENT_ID = process.env.KAKAO_CLIENT_ID;
const KAKAO_CLIENT_SECRET = process.env.KAKAO_CLIENT_SECRET;

// routes/naver-auth.ts와 동일한 방식: Vite dev proxy를 거치면 원래 host가 유실되므로 고정 도메인 사용
const APP_DOMAIN = process.env.APP_DOMAIN ?? process.env.REPLIT_DEV_DOMAIN ?? "verifyme.kr";

// 카카오 디벨로퍼스 콘솔의 "동의항목"에서 선택 동의로 설정되어 있어야 실제 값이 내려온다.
// 2026-07-06: 이름/성별/생일/출생연도/카카오계정(전화번호) 항목 검수 승인 완료.
const KAKAO_SCOPE = "profile_nickname,account_email,name,gender,birthday,birthyear,phone_number";

function getCallbackUrl(req: Request): string {
  const prefix = req.originalUrl.startsWith("/api/") ? "/api" : "";
  return `https://${APP_DOMAIN}${prefix}/v1/auth/kakao/callback`;
}

/** "+82 10-1234-5678" 같은 카카오 표기를 "01012345678"로 정규화 */
function normalizeKakaoPhone(raw: string | undefined | null): string {
  if (!raw) return "";
  let s = raw.trim();
  if (s.startsWith("+82")) {
    s = s.slice(3).replace(/[^0-9]/g, "");
    if (s && !s.startsWith("0")) s = `0${s}`;
  } else {
    s = s.replace(/[^0-9]/g, "");
  }
  return s;
}

interface KakaoStatePayload {
  purpose: "kakao_login";
  nonce: string;
}

interface KakaoAccount {
  profile?: { nickname?: string; profile_image_url?: string };
  email?: string;
  name?: string;
  gender?: "male" | "female";
  birthday?: string; // MMDD
  birthyear?: string; // YYYY
  phone_number?: string;
}

// ---------------------------------------------------------------------------
// GET /v1/auth/kakao/start  (공개 — 로그인 전 상태이므로 인증 불필요)
// ---------------------------------------------------------------------------
router.get("/v1/auth/kakao/start", (req, res) => {
  if (!KAKAO_CLIENT_ID) {
    res.status(503).json({ error: "카카오 로그인이 아직 설정되지 않았습니다 (KAKAO_CLIENT_ID 누락)" });
    return;
  }

  const state = signStatePayload(
    { purpose: "kakao_login", nonce: Math.random().toString(36).slice(2) } satisfies KakaoStatePayload,
    "10m",
  );

  const callbackUrl = getCallbackUrl(req);
  const authUrl =
    "https://kauth.kakao.com/oauth/authorize" +
    `?response_type=code` +
    `&client_id=${encodeURIComponent(KAKAO_CLIENT_ID)}` +
    `&redirect_uri=${encodeURIComponent(callbackUrl)}` +
    `&state=${encodeURIComponent(state)}` +
    `&scope=${encodeURIComponent(KAKAO_SCOPE)}`;

  res.redirect(authUrl);
});

// ---------------------------------------------------------------------------
// GET /v1/auth/kakao/callback  (공개 — 카카오가 브라우저를 리디렉션)
// ---------------------------------------------------------------------------
router.get("/v1/auth/kakao/callback", async (req, res) => {
  const code = String(req.query["code"] ?? "");
  const state = String(req.query["state"] ?? "");
  const kakaoError = req.query["error"] as string | undefined;

  const redirectFail = (reason: string) => res.redirect(`/login?kakao_error=${encodeURIComponent(reason)}`);

  if (kakaoError || !code || !state) {
    redirectFail(kakaoError ?? "missing_code");
    return;
  }

  let statePayload: KakaoStatePayload;
  try {
    statePayload = verifyStatePayload<KakaoStatePayload>(state);
    if (statePayload.purpose !== "kakao_login") throw new Error("bad_purpose");
  } catch {
    redirectFail("invalid_state");
    return;
  }

  try {
    const callbackUrl = getCallbackUrl(req);
    const tokenRes = await fetch("https://kauth.kakao.com/oauth/token", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "authorization_code",
        client_id: KAKAO_CLIENT_ID ?? "",
        ...(KAKAO_CLIENT_SECRET ? { client_secret: KAKAO_CLIENT_SECRET } : {}),
        redirect_uri: callbackUrl,
        code,
      }),
    });
    const tokenData = (await tokenRes.json()) as { access_token?: string; error?: string };
    if (!tokenData.access_token) {
      throw new Error(tokenData.error ?? "TOKEN_EXCHANGE_FAILED");
    }

    const profileRes = await fetch("https://kapi.kakao.com/v2/user/me", {
      headers: { Authorization: `Bearer ${tokenData.access_token}` },
    });
    const profileData = (await profileRes.json()) as {
      id?: number;
      kakao_account?: KakaoAccount;
    };

    if (!profileData.id) {
      throw new Error("PROFILE_FETCH_FAILED");
    }

    const account = profileData.kakao_account ?? {};
    const kakaoId = String(profileData.id);
    const kakaoProfileFields = {
      kakaoNickname: account.profile?.nickname ?? null,
      kakaoGender: account.gender ?? null,
      kakaoBirthday: account.birthday ?? null,
      kakaoBirthyear: account.birthyear ?? null,
      kakaoMobile: normalizeKakaoPhone(account.phone_number) || null,
      kakaoProfileImage: account.profile?.profile_image_url ?? null,
    };

    // 1) 이미 카카오로 연동된 계정이 있으면 그대로 로그인 (프로필은 매번 최신값으로 갱신)
    let [user] = await db.select().from(usersTable).where(eq(usersTable.kakaoId, kakaoId)).limit(1);

    if (user) {
      const [updated] = await db
        .update(usersTable)
        .set(kakaoProfileFields)
        .where(eq(usersTable.id, user.id))
        .returning();
      user = updated;
    } else {
      // 2) 같은 이메일의 기존(이메일/비번) 계정이 있으면 자동 연동하지 않고 안내만 한다
      //    (카카오 측 이메일 검증 여부를 신뢰할 수 없어 계정 탈취 방지 차원에서 자동 연동 금지)
      if (account.email) {
        const [existingByEmail] = await db
          .select({ id: usersTable.id })
          .from(usersTable)
          .where(eq(usersTable.email, account.email.toLowerCase()))
          .limit(1);
        if (existingByEmail) {
          redirectFail("email_exists");
          return;
        }
      }

      // 3) 신규 가입 (비밀번호 없음)
      const email = account.email?.toLowerCase() ?? `kakao_${kakaoId}@users.verifyme.kr`;
      const [created] = await db
        .insert(usersTable)
        .values({
          email,
          passwordHash: null,
          name: account.name || account.profile?.nickname || "카카오 사용자",
          company: "",
          planId: "starter",
          kakaoId,
          ...kakaoProfileFields,
        })
        .returning();
      user = created;
      logger.info({ userId: user.id }, "카카오 로그인으로 신규 계정 생성");
    }

    const token = signToken({ userId: user.id, email: user.email, tokenVersion: user.tokenVersion ?? 0 });
    res.redirect(`/login?kakao_token=${encodeURIComponent(token)}`);
  } catch (err: unknown) {
    const errMsg = err instanceof Error ? err.message : String(err);
    logger.error({ errMsg }, "카카오 로그인 콜백 실패");
    redirectFail("server_error");
  }
});

export default router;
