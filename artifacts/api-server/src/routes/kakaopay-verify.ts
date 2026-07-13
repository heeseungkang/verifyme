/**
 * 카카오페이 로그인 기반 본인인증 (developers.kakaopay.com 별도 앱)
 *
 * POST /v1/verify/kakaopay/start        — 세션 생성 + KakaoPay authorize URL 발급 (JWT 필요)
 * GET  /v1/verify/kakaopay/callback     — OAuth 콜백 (공개, state로 세션 조회)
 * GET  /v1/verify/kakaopay/status/:id  — 세션 상태 폴링 (JWT 필요)
 *
 * 흐름:
 *   1. 사용자가 이름/전화번호/생년월일/성별 입력 후 /start 호출 → 세션 생성, authUrl 반환
 *   2. 브라우저를 authUrl로 리디렉션 (KakaoTalk 딥링크 경유, 모바일 전용)
 *      oauth.kakaopay.com/v1/authorize → link.kakaopay.com → fest.kakaopay.com (KakaoTalk 내부)
 *   3. 인증 완료 후 /callback으로 code+state 리디렉션
 *   4. code → access_token 교환 (open-api.kakaopay.com/oauth/token)
 *   5. open-api.kakaopay.com/users/v2/me 사용자 정보 조회
 *   6. 이름/전화번호/생년월일/성별 비교 검증
 *   7. 프론트엔드로 리디렉션 (성공/실패 + sessionId)
 *
 * 인증 서버 구조 (Kakao 로그인과 완전히 별개):
 *   Authorize : oauth.kakaopay.com/v1/authorize
 *   Token     : open-api.kakaopay.com/oauth/token  (소문자+숫자 72자 토큰)
 *   User info : open-api.kakaopay.com/users/v2/me
 *
 * 환경변수:
 *   KAKAOPAY_CLIENT_SECRET — developers.kakaopay.com 앱의 Client Secret
 *   KAKAOPAY_AUTHORIZE_URL  — 콘솔 [애플리케이션 > 카카오페이 로그인 > OAuth Authorize URL]
 *                             Redirect URL1 (https://verify.me.kr/api/v1/verify/kakaopay/callback) 용
 *                             redirect_uri·client_id가 이미 포함된 완성 URL
 *   KAKAOPAY_AUTHORIZE_URL2 — 위와 동일하나 Redirect URL2 (https://verify.me.kr/v1/verify/kakaopay/callback) 용
 *
 * 사용자 정보 응답 스키마 (공식 문서 확인):
 *   flat 구조: { id, name, birthday(YYYYMMDD), year_of_birth(YYYY),
 *                gender(MALE|FEMALE), phone_number, phone_carrier, ci, email }
 */

import { Router, type Request } from "express";
import { z } from "zod";
import crypto from "crypto";
import { and, eq, notInArray } from "drizzle-orm";
import { db, verificationSessionsTable } from "@workspace/db";
import { requireJwt, type AuthRequest } from "../middlewares/requireJwt";
import { logger } from "../lib/logger";
import { popupDonePath } from "../lib/oauthPopup";

const router = Router();

const KAKAOPAY_CLIENT_SECRET = process.env.KAKAOPAY_CLIENT_SECRET;
/**
 * 콘솔 Authorize URL1 — redirect_uri = https://verify.me.kr/api/v1/verify/kakaopay/callback
 * client_id·redirect_uri가 이미 포함된 완성형 URL. state만 추가해서 사용.
 */
const KAKAOPAY_AUTHORIZE_URL = process.env.KAKAOPAY_AUTHORIZE_URL;
/**
 * 콘솔 Authorize URL2 — redirect_uri = https://verify.me.kr/v1/verify/kakaopay/callback
 * /api 접두사 없는 경로로 진입할 때 사용.
 */
const KAKAOPAY_AUTHORIZE_URL2 = process.env.KAKAOPAY_AUTHORIZE_URL2;

/** 카카오페이 토큰 발급 엔드포인트 (확인됨: 400 "잘못된 요청" = 앱 인식, 코드만 무효) */
const KAKAOPAY_TOKEN_URL = "https://open-api.kakaopay.com/oauth/token";
/** 카카오페이 사용자 정보 조회 엔드포인트 (확인됨: 401 Unauthorized) */
const KAKAOPAY_USERINFO_URL = "https://open-api.kakaopay.com/users/v2/me";

const APP_DOMAIN = process.env.APP_DOMAIN ?? process.env.REPLIT_DEV_DOMAIN ?? "verify.me.kr";

const StartBody = z.object({
  name: z.string().min(1),
  phone: z.string().min(10).max(11),
  birthdate: z.string().regex(/^\d{8}$/),
  gender: z.enum(["M", "F"]),
  returnTab: z.enum(["easy-auth", "unified"]).optional(),
  popup: z.boolean().optional(),
});

function normalizeGender(g: string | undefined): "male" | "female" | "unknown" {
  if (g === "male") return "male";
  if (g === "female") return "female";
  return "unknown";
}

function toMF(g: string | undefined): "M" | "F" | null {
  if (g === "male") return "M";
  if (g === "female") return "F";
  return null;
}

/**
 * 요청 경로에 따라 적합한 Authorize URL 객체와 baked-in redirect_uri / client_id를 반환.
 * - /api/v1/... 경로 → KAKAOPAY_AUTHORIZE_URL  (URL1: verify.me.kr/api/...)
 * - /v1/...     경로 → KAKAOPAY_AUTHORIZE_URL2 (URL2: verify.me.kr/v1/...)
 * redirect_uri·client_id는 콘솔 URL에 이미 포함되어 있으므로 그대로 사용.
 */
function selectAuthorizeContext(req: Request): {
  authorizeBaseUrl: URL;
  redirectUri: string;
  clientId: string;
} | null {
  const hasApiPrefix = req.originalUrl.startsWith("/api/");
  const rawUrl = hasApiPrefix
    ? (KAKAOPAY_AUTHORIZE_URL ?? KAKAOPAY_AUTHORIZE_URL2)
    : (KAKAOPAY_AUTHORIZE_URL2 ?? KAKAOPAY_AUTHORIZE_URL);

  if (!rawUrl) return null;

  const urlObj = new URL(rawUrl);
  const redirectUri = urlObj.searchParams.get("redirect_uri") ?? "";
  const clientId = urlObj.searchParams.get("client_id") ?? "";
  if (!redirectUri || !clientId) return null;

  return { authorizeBaseUrl: urlObj, redirectUri, clientId };
}

function normalizePhone(raw: string | undefined | null): string {
  return (raw ?? "").replace(/[^0-9]/g, "");
}

/** "+82 10-1234-5678" 또는 "+821012345678" → "01012345678" */
function normalizeKakaoPayPhone(raw: string | undefined | null): string {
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

/**
 * open-api.kakaopay.com/users/v2/me 응답 파싱.
 *
 * 공식 스키마 (flat 구조):
 *   id            String   사용자 고유 ID (APP USER ID)
 *   name          String?  사용자 이름
 *   birthday      String?  생년월일 YYYYMMDD
 *   year_of_birth String?  출생 연도 YYYY (birthday가 MMDD인 경우 조합용)
 *   gender        String?  MALE | FEMALE (대문자)
 *   phone_number  String?  01012345678 형식
 *   phone_carrier String?  SKT | KT | LGT | SKTMVNO | KTMVNO | LGTMVNO
 *   ci            String?  CI
 *   email         String?  이메일
 *
 * 중첩 구조(kakao_pay_account / kakao_account) fallback 유지.
 */
function parseKakaoPayProfile(raw: Record<string, unknown>): {
  userId: string | number | undefined;
  name: string | undefined;
  phone: string;
  birthdate: string;
  gender: string | undefined;
  ci: string | undefined;
} {
  // 공식 응답은 flat. nested 구조는 혹시 모를 변경에 대비한 fallback.
  const acct = (
    (raw["kakao_pay_account"] as Record<string, unknown> | undefined) ??
    (raw["kakao_account"] as Record<string, unknown> | undefined) ??
    raw
  );

  // 공식 필드: id (not user_id)
  const userId = (raw["id"] ?? raw["user_id"]) as string | number | undefined;
  const name = (acct["name"] as string | undefined);
  const rawPhone = (acct["phone_number"] as string | undefined);

  // 공식 필드: birthday (YYYYMMDD 8자리) + year_of_birth (YYYY)
  // birthday가 8자리이면 그대로 사용; 4자리(MMDD)이면 year_of_birth와 조합
  const birthdayRaw = (acct["birthday"] as string | undefined) ?? "";
  const yearOfBirth = (acct["year_of_birth"] as string | undefined) ?? "";
  const rawBirthdate =
    birthdayRaw.length === 8
      ? birthdayRaw
      : yearOfBirth && birthdayRaw
        ? `${yearOfBirth}${birthdayRaw}`
        : yearOfBirth
          ? yearOfBirth        // YYYY만 있으면 일단 보관
          : (acct["birthdate"] as string | undefined) ?? ""; // legacy fallback

  // 공식 필드: gender = "MALE" | "FEMALE" (대문자) → 내부에서는 소문자로 정규화
  const rawGender = (acct["gender"] as string | undefined);
  const gender = rawGender ? rawGender.toLowerCase() : undefined;

  const ci = (acct["ci"] as string | undefined);

  return {
    userId,
    name,
    phone: normalizeKakaoPayPhone(rawPhone),
    birthdate: rawBirthdate,
    gender,
    ci,
  };
}

// ---------------------------------------------------------------------------
// POST /v1/verify/kakaopay/start
// ---------------------------------------------------------------------------
router.post("/v1/verify/kakaopay/start", requireJwt, async (req: AuthRequest, res) => {
  const authCtx = selectAuthorizeContext(req);
  if (!authCtx) {
    res.status(503).json({
      error: "카카오페이 로그인이 설정되지 않았습니다 (KAKAOPAY_AUTHORIZE_URL 누락)",
    });
    return;
  }

  const parsed = StartBody.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message ?? "Invalid request" });
    return;
  }
  const { name, phone, birthdate, gender, returnTab, popup } = parsed.data;

  const sessionId = crypto.randomUUID();
  const state = crypto.randomBytes(16).toString("hex");
  const expiresAt = new Date(Date.now() + 5 * 60 * 1000);

  await db.insert(verificationSessionsTable).values({
    id: sessionId,
    userId: req.userId!,
    method: "kakaopay",
    status: "pending",
    phone: normalizePhone(phone),
    metadata: JSON.stringify({
      state,
      expectedName: name,
      expectedBirthdate: birthdate,
      expectedGender: gender,
      returnTab,
      popup: !!popup,
      // 토큰 교환 시 사용할 redirect_uri·client_id (authorize URL에서 추출)
      redirectUri: authCtx.redirectUri,
      clientId: authCtx.clientId,
    }),
    expiresAt,
  });

  // Authorize URL = 콘솔 발급 URL(redirect_uri·client_id 포함) + state만 추가
  // KakaoPay는 모바일 전용(KakaoTalk 딥링크). 흐름:
  //   oauth.kakaopay.com/v1/authorize → link.kakaopay.com → fest.kakaopay.com (KakaoTalk 내부)
  const authUrlObj = authCtx.authorizeBaseUrl;
  authUrlObj.searchParams.set("state", state);
  const authUrl = authUrlObj.toString();

  res.status(202).json({
    sessionId,
    authUrl,
    expiresAt: expiresAt.toISOString(),
  });
});

// ---------------------------------------------------------------------------
// GET /v1/verify/kakaopay/callback  (공개 — KakaoPay 인증서버가 브라우저를 리디렉션)
// ---------------------------------------------------------------------------
router.get("/v1/verify/kakaopay/callback", async (req, res) => {
  const calledAt = Date.now();
  const code = String(req.query["code"] ?? "");
  const state = String(req.query["state"] ?? "");
  const oauthError = req.query["error"] as string | undefined;

  const apiPrefix = req.originalUrl.startsWith("/api/") ? "/api" : "";
  const apiBase = `https://${APP_DOMAIN}${apiPrefix}`;

  let redirectBase = "/dashboard?tab=unified&method=kakaopay";

  if (oauthError || !code) {
    logger.warn({ oauthError, hasCode: !!code, hasState: !!state }, "카카오페이 콜백 오류 또는 필수 파라미터 누락");
    res.redirect(popupDonePath(apiBase, `${redirectBase}&naver_result=error`));
    return;
  }

  const sessions = await db
    .select()
    .from(verificationSessionsTable)
    .where(eq(verificationSessionsTable.method, "kakaopay"));

  // state로 세션 조회 (정상 경로)
  // KakaoPay가 state를 반환하지 않을 경우 가장 최근 대기 중인 세션으로 fallback
  let dbSession = state
    ? sessions.find((s) => {
        if (!s.metadata) return false;
        try {
          return (JSON.parse(s.metadata) as { state?: string }).state === state;
        } catch {
          return false;
        }
      })
    : undefined;

  if (!dbSession && !state) {
    logger.warn("카카오페이 콜백: state 파라미터 없음 → 최근 대기 세션으로 fallback 시도");
    // state 없이 온 경우: 10분 이내 생성된 pending 세션 중 가장 최근 것
    const tenMinAgo = new Date(Date.now() - 10 * 60 * 1000);
    dbSession = sessions
      .filter(
        (s) =>
          s.status === "pending" &&
          s.createdAt &&
          new Date(s.createdAt) > tenMinAgo,
      )
      .sort((a, b) => new Date(b.createdAt!).getTime() - new Date(a.createdAt!).getTime())[0];
  }

  if (!dbSession) {
    logger.warn({ state: state || "(없음)" }, "카카오페이 콜백: 세션 없음");
    res.redirect(popupDonePath(apiBase, `${redirectBase}&naver_result=error&reason=session_not_found`));
    return;
  }

  const meta = JSON.parse(dbSession.metadata ?? "{}") as {
    state?: string;
    expectedName?: string;
    expectedBirthdate?: string;
    expectedGender?: string;
    returnTab?: string;
    popup?: boolean;
    // start 시점에 authorize URL에서 추출해 저장
    redirectUri?: string;
    clientId?: string;
  };
  if (meta.returnTab === "unified") {
    redirectBase = "/dashboard?tab=unified&method=kakaopay";
  }

  if (new Date() > new Date(dbSession.expiresAt)) {
    await db
      .update(verificationSessionsTable)
      .set({ status: "expired" })
      .where(eq(verificationSessionsTable.id, dbSession.id))
      .catch(() => {});
    res.redirect(popupDonePath(apiBase, `${redirectBase}&naver_result=expired&sessionId=${dbSession.id}`));
    return;
  }

  // redirect_uri·client_id는 start 시 저장된 값 사용 (authorize URL의 baked-in 값과 정확히 일치)
  const tokenRedirectUri = meta.redirectUri ?? "";
  const tokenClientId = meta.clientId ?? "";

  try {
    // client_secret는 KakaoPay 토큰 엔드포인트 필수 파라미터
    if (!KAKAOPAY_CLIENT_SECRET) {
      throw new Error("KAKAOPAY_CLIENT_SECRET 환경변수가 설정되지 않았습니다");
    }

    // 1. code → access_token 교환 (open-api.kakaopay.com)
    const tokenRes = await fetch(KAKAOPAY_TOKEN_URL, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded;charset=utf-8" },
      body: new URLSearchParams({
        grant_type: "authorization_code",
        client_id: tokenClientId,
        client_secret: KAKAOPAY_CLIENT_SECRET,
        redirect_uri: tokenRedirectUri,
        code,
      }),
    });
    const tokenData = (await tokenRes.json()) as {
      access_token?: string;
      error?: string;
      error_message?: string;
      error_code?: number;
    };
    if (!tokenData.access_token) {
      throw new Error(
        tokenData.error ??
          (tokenData.error_message ? `KP_ERR ${tokenData.error_code}: ${tokenData.error_message}` : "TOKEN_EXCHANGE_FAILED"),
      );
    }

    // 2. 카카오페이 사용자 정보 조회 (open-api.kakaopay.com/users/v2/me)
    //    ⚠️ 응답 스키마 미확인 — parseKakaoPayProfile()로 유연하게 파싱
    const profileRes = await fetch(KAKAOPAY_USERINFO_URL, {
      headers: { Authorization: `Bearer ${tokenData.access_token}` },
    });
    const profileRaw = (await profileRes.json()) as Record<string, unknown>;

    // 첫 실사용 시 이 로그로 실제 필드 구조를 확인해 parseKakaoPayProfile() 조정
    logger.info(
      {
        sessionId: dbSession.id,
        httpStatus: profileRes.status,
        responseKeys: Object.keys(profileRaw),
        hasKakaoPayAccount: "kakao_pay_account" in profileRaw,
        hasKakaoAccount: "kakao_account" in profileRaw,
        topLevelFields: Object.fromEntries(
          Object.entries(profileRaw).map(([k, v]) => [
            k,
            typeof v === "object" && v !== null ? `{${Object.keys(v as object).join(",")}}` : typeof v,
          ]),
        ),
      },
      "카카오페이 사용자정보 raw 구조",
    );

    if (!profileRes.ok) {
      const errMsg = (profileRaw["error_message"] as string | undefined) ?? "PROFILE_FETCH_FAILED";
      throw new Error(`USERINFO_HTTP_${profileRes.status}: ${errMsg}`);
    }

    const profile = parseKakaoPayProfile(profileRaw);

    if (!profile.userId && !profile.phone) {
      throw new Error("PROFILE_EMPTY");
    }

    const hasName = !!profile.name;
    const nameSkipped = !hasName;
    const nameMatch = nameSkipped ? true : profile.name!.trim() === (meta.expectedName ?? "").trim();
    const phoneMatch = !!profile.phone && profile.phone === dbSession.phone;
    const birthdateMatch = !!profile.birthdate && profile.birthdate === (meta.expectedBirthdate ?? "");
    const genderMatch = !!profile.gender && toMF(profile.gender) === (meta.expectedGender ?? "");

    // 전화번호 + 생년월일 일치 시 성공
    const verified = phoneMatch && birthdateMatch;

    if (!verified) {
      logger.warn(
        {
          sessionId: dbSession.id,
          verified,
          nameMatch,
          nameSkipped,
          phoneMatch,
          birthdateMatch,
          genderMatch,
          hasPhone: !!profile.phone,
          hasBirthdate: !!profile.birthdate,
          hasCi: !!profile.ci,
        },
        "카카오페이 본인확인 불일치",
      );
    }

    await db
      .update(verificationSessionsTable)
      .set({
        status: verified ? "verified" : "failed",
        verifiedAt: verified ? new Date() : undefined,
        verifiedName: profile.name ?? null,
        verifiedBirthdate: profile.birthdate || null,
        verifiedGender: normalizeGender(profile.gender),
        verifiedCi: profile.ci ?? null,
        metadata: JSON.stringify({
          ...meta,
          nameMatch,
          nameSkipped,
          phoneMatch,
          birthdateMatch,
          genderMatch,
          error: verified ? undefined : "MISMATCH",
          diagnostics: {
            hasName,
            hasPhone: !!profile.phone,
            hasBirthdate: !!profile.birthdate,
            hasGender: !!profile.gender,
            hasCi: !!profile.ci,
          },
        }),
      })
      .where(eq(verificationSessionsTable.id, dbSession.id));

    const target = `${redirectBase}&naver_result=${verified ? "success" : "mismatch"}&sessionId=${dbSession.id}`;

    // 카카오페이 로그인은 로그아웃 API가 없으므로 바로 popupDonePath로 이동.
    res.redirect(popupDonePath(apiBase, target));
  } catch (err: unknown) {
    const errMsg = err instanceof Error ? err.message : String(err);
    logger.error({ sessionId: dbSession.id, errMsg }, "카카오페이 OAuth 콜백 실패");
    await db
      .update(verificationSessionsTable)
      .set({
        status: "failed",
        metadata: JSON.stringify({
          ...JSON.parse(dbSession.metadata ?? "{}"),
          error: "AUTOMATION_ERROR",
          detail: errMsg,
        }),
      })
      .where(eq(verificationSessionsTable.id, dbSession.id))
      .catch(() => {});
    res.redirect(popupDonePath(apiBase, `${redirectBase}&naver_result=error&sessionId=${dbSession.id}`));
  }
});

// ---------------------------------------------------------------------------
// GET /v1/verify/kakaopay/logout-done
// 이전 버전(카카오 로그인 방식)과의 호환을 위해 유지.
// 카카오페이 로그인은 로그아웃 API가 없으므로 이 경로는 더 이상 호출되지 않음.
// Kakao 콘솔에 등록된 URI: https://verify.me.kr/api/v1/verify/kakaopay/logout-done
// ---------------------------------------------------------------------------
router.get("/v1/verify/kakaopay/logout-done", async (req, res) => {
  const apiPrefix = req.originalUrl.startsWith("/api/") ? "/api" : "";
  const apiBase = `https://${APP_DOMAIN}${apiPrefix}`;
  const sessionId = String(req.query["sessionId"] ?? "");

  if (!sessionId.match(/^[0-9a-f-]{36}$/i)) {
    res.redirect(popupDonePath(apiBase, "/dashboard?tab=unified&method=kakaopay&naver_result=error"));
    return;
  }

  const sessions = await db
    .select()
    .from(verificationSessionsTable)
    .where(eq(verificationSessionsTable.id, sessionId))
    .catch(() => []);

  const session = sessions[0];
  if (!session) {
    res.redirect(popupDonePath(apiBase, "/dashboard?tab=unified&method=kakaopay&naver_result=error&sessionId=" + sessionId));
    return;
  }

  let returnTab = "unified";
  try {
    const m = JSON.parse(session.metadata ?? "{}") as { returnTab?: string };
    if (m.returnTab) returnTab = m.returnTab;
  } catch { /* ignore */ }

  const result =
    session.status === "verified" ? "success" :
    session.status === "failed" ? "mismatch" : "error";

  const target = `/dashboard?tab=${returnTab}&method=kakaopay&naver_result=${result}&sessionId=${sessionId}`;
  res.redirect(popupDonePath(apiBase, target));
});

// ---------------------------------------------------------------------------
// GET /v1/verify/kakaopay/status/:sessionId
// ---------------------------------------------------------------------------
router.get("/v1/verify/kakaopay/status/:sessionId", requireJwt, async (req: AuthRequest, res) => {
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

  const [idVerified] = await db
    .select({ id: verificationSessionsTable.id })
    .from(verificationSessionsTable)
    .where(
      and(
        eq(verificationSessionsTable.userId, req.userId!),
        eq(verificationSessionsTable.status, "verified"),
        notInArray(verificationSessionsTable.method, ["naver", "kakao", "kakaopay"]),
      ),
    )
    .limit(1);

  res.json({
    sessionId,
    status: isExpired && dbSession.status === "pending" ? "expired" : dbSession.status,
    name: dbSession.verifiedName ?? null,
    birthdate: dbSession.verifiedBirthdate ?? null,
    gender: dbSession.verifiedGender ?? null,
    ci: dbSession.verifiedCi ?? null,
    verifiedAt: dbSession.verifiedAt,
    memberType: idVerified ? "인증회원" : "일반회원",
    error: (meta["error"] as string | undefined) ?? null,
    nameMatch: meta["nameMatch"] ?? null,
    nameSkipped: meta["nameSkipped"] ?? null,
    phoneMatch: meta["phoneMatch"] ?? null,
    birthdateMatch: meta["birthdateMatch"] ?? null,
    genderMatch: meta["genderMatch"] ?? null,
    diagnostics: meta["diagnostics"] ?? null,
  });
});

export default router;
