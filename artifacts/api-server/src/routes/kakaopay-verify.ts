/**
 * 카카오페이 로그인 기반 본인인증 (kakaopay.com 별도 앱)
 *
 * POST /v1/verify/kakaopay/start        — 세션 생성 + KakaoPay authorize URL 발급 (JWT 필요)
 * GET  /v1/verify/kakaopay/callback     — OAuth 콜백 (공개, state로 세션 조회)
 * GET  /v1/verify/kakaopay/status/:id  — 세션 상태 폴링 (JWT 필요)
 *
 * 흐름:
 *   1. 사용자가 이름/전화번호/생년월일/성별 입력 후 /start 호출 → 세션 생성, authUrl 반환
 *   2. 브라우저를 authUrl로 리디렉션 → 사용자가 카카오페이 로그인 진행 (KakaoTalk 필요)
 *   3. KakaoPay 인증서버가 /callback으로 code+state와 함께 리디렉션
 *   4. code → access_token 교환 (open-api.kakaopay.com/oauth/token)
 *   5. open-api.kakaopay.com/users/v2/me 사용자 정보 조회
 *   6. 이름/전화번호/생년월일/성별 비교 검증
 *   7. 프론트엔드로 리디렉션 (성공/실패 + sessionId)
 *
 * 카카오페이 로그인은 developers.kakaopay.com에서 별도 앱 등록 필요.
 * 카카오 로그인(kauth.kakao.com)과 완전히 별개의 인증 서버를 사용하며,
 * 발급 토큰은 소문자+숫자 72자 형식 (Kakao 토큰과 다름).
 * 카카오페이 로그인은 KakaoTalk이 설치된 모바일 환경에서만 가능.
 *
 * 환경변수:
 *   KAKAOPAY_CLIENT_ID     — developers.kakaopay.com 앱의 Client ID
 *   KAKAOPAY_CLIENT_SECRET — developers.kakaopay.com 앱의 Client Secret
 *   KAKAOPAY_AUTHORIZE_URL — 개발자센터 [애플리케이션 > 카카오페이 로그인 > OAuth Authorize URL 조회]
 *                            에서 확인한 Authorize URL (redirect_uri, state는 코드에서 추가)
 *                            예: https://open-api.kakaopay.com/oauth/authorize?client_id=XXX&...
 *
 * ⚠️ 사용자 정보 응답 스키마는 문서 비공개로 확인 불가.
 *   첫 실사용 시 로그의 "카카오페이 사용자정보 raw 구조"를 확인해
 *   parseKakaoPayProfile() 함수의 필드명을 조정해야 할 수 있음.
 */

import { Router, type Request } from "express";
import { z } from "zod";
import crypto from "crypto";
import { and, eq, notInArray } from "drizzle-orm";
import { db, verificationSessionsTable } from "@workspace/db";
import { requireJwt, type AuthRequest } from "../middlewares/requireJwt";
import { logger } from "../lib/logger";
import { POPUP_FRESH_LOGIN_THRESHOLD_MS, popupDonePath } from "../lib/oauthPopup";

const router = Router();

const KAKAOPAY_CLIENT_ID = process.env.KAKAOPAY_CLIENT_ID;
const KAKAOPAY_CLIENT_SECRET = process.env.KAKAOPAY_CLIENT_SECRET;
/** developers.kakaopay.com 콘솔 [애플리케이션 > 카카오페이 로그인 > OAuth Authorize URL 조회] */
const KAKAOPAY_AUTHORIZE_URL = process.env.KAKAOPAY_AUTHORIZE_URL;

/** 카카오페이 토큰 발급 엔드포인트 (open-api.kakaopay.com — kauth.kakao.com과 다름) */
const KAKAOPAY_TOKEN_URL = "https://open-api.kakaopay.com/oauth/token";
/** 카카오페이 사용자 정보 조회 엔드포인트 */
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

function getCallbackUrl(req: Request): string {
  const prefix = req.originalUrl.startsWith("/api/") ? "/api" : "";
  return `https://${APP_DOMAIN}${prefix}/v1/verify/kakaopay/callback`;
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
 * ⚠️ 문서 비공개로 정확한 스키마 미확인.
 * 아래 우선순위로 폴백 시도:
 *   1. flat 구조: { name, phone_number, birthdate(YYYYMMDD), gender }
 *   2. nested kakao_pay_account: { kakao_pay_account: { name, phone_number, ... } }
 *   3. Kakao 호환 kakao_account: { kakao_account: { name, phone_number, birthyear, birthday, ... } }
 *
 * 첫 실사용 시 로그 "카카오페이 사용자정보 raw 구조"를 확인해 수정 필요 여부를 판단.
 */
function parseKakaoPayProfile(raw: Record<string, unknown>): {
  userId: string | number | undefined;
  name: string | undefined;
  phone: string;
  birthdate: string;
  gender: string | undefined;
  ci: string | undefined;
} {
  // nested 구조 우선 (kakao_pay_account → kakao_account → 루트)
  const acct = (
    (raw["kakao_pay_account"] as Record<string, unknown> | undefined) ??
    (raw["kakao_account"] as Record<string, unknown> | undefined) ??
    raw
  );

  const userId = (raw["user_id"] ?? raw["id"]) as string | number | undefined;
  const name = (acct["name"] as string | undefined);
  const rawPhone = (acct["phone_number"] as string | undefined);

  // birthdate: 단일 YYYYMMDD 또는 birthyear(YYYY) + birthday(MMDD) 분리 형식 모두 지원
  const rawBirthdate =
    (acct["birthdate"] as string | undefined) ??
    (acct["birthyear"] && acct["birthday"]
      ? `${acct["birthyear"]}${acct["birthday"]}`
      : "");

  const gender = (acct["gender"] as string | undefined);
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
  if (!KAKAOPAY_AUTHORIZE_URL || !KAKAOPAY_CLIENT_ID) {
    res.status(503).json({
      error: "카카오페이 로그인이 설정되지 않았습니다 (KAKAOPAY_AUTHORIZE_URL 또는 KAKAOPAY_CLIENT_ID 누락)",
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
    }),
    expiresAt,
  });

  const callbackUrl = getCallbackUrl(req);

  // Authorize URL = 콘솔에서 발급된 고정 URL + redirect_uri + state
  // KakaoPay는 모바일 전용(KakaoTalk 필요)이므로 QR 래퍼 없이 직접 URL 반환.
  // 프론트엔드에서 PC 사용자에게 QR 코드를 표시하거나 모바일 안내를 해야 함.
  const authUrlObj = new URL(KAKAOPAY_AUTHORIZE_URL);
  authUrlObj.searchParams.set("redirect_uri", callbackUrl);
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

  if (oauthError || !code || !state) {
    res.redirect(popupDonePath(apiBase, `${redirectBase}&naver_result=error`));
    return;
  }

  const sessions = await db
    .select()
    .from(verificationSessionsTable)
    .where(eq(verificationSessionsTable.method, "kakaopay"));

  const dbSession = sessions.find((s) => {
    if (!s.metadata) return false;
    try {
      return (JSON.parse(s.metadata) as { state?: string }).state === state;
    } catch {
      return false;
    }
  });

  if (!dbSession) {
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
  };
  if (meta.returnTab === "unified") {
    redirectBase = "/dashboard?tab=unified&method=kakaopay";
  }
  const isPopup = meta.popup === true;

  if (new Date() > new Date(dbSession.expiresAt)) {
    await db
      .update(verificationSessionsTable)
      .set({ status: "expired" })
      .where(eq(verificationSessionsTable.id, dbSession.id))
      .catch(() => {});
    res.redirect(popupDonePath(apiBase, `${redirectBase}&naver_result=expired&sessionId=${dbSession.id}`));
    return;
  }

  try {
    const callbackUrl = getCallbackUrl(req);

    // 1. code → access_token 교환 (open-api.kakaopay.com — kauth.kakao.com과 다른 서버)
    const tokenRes = await fetch(KAKAOPAY_TOKEN_URL, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "authorization_code",
        client_id: KAKAOPAY_CLIENT_ID ?? "",
        ...(KAKAOPAY_CLIENT_SECRET ? { client_secret: KAKAOPAY_CLIENT_SECRET } : {}),
        redirect_uri: callbackUrl,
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

    // 카카오페이 로그인은 로그아웃 API가 없음.
    // 팝업 흐름에서도 로그아웃 없이 바로 popupDonePath로 이동.
    void calledAt; // 사용 안 함 (logout elapsed 계산 제거)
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
