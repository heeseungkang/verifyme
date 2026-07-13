/**
 * 카카오 로그인 기반 "간편인증" (이름/전화번호/생년월일/성별 검증)
 *
 * POST /v1/verify/kakao/start          — 세션 생성 + 카카오 로그인 authorize URL 발급 (JWT 필요)
 * GET  /v1/verify/kakao/callback       — 카카오 OAuth 콜백 (공개, state로 세션 조회, 헤더 인증 불가)
 * GET  /v1/verify/kakao/status/:sessionId — 세션 상태 폴링 (JWT 필요)
 *
 * 흐름:
 *   1. 대시보드에서 이름/전화번호/생년월일/성별을 입력하고 /start 호출 → 세션(state) 생성, authUrl 반환
 *   2. 브라우저를 authUrl로 리디렉션 → 사용자가 카카오 로그인 진행
 *   3. 카카오가 /callback으로 code+state와 함께 리디렉션
 *   4. code → access_token 교환 → 카카오 프로필(v2/user/me) 조회
 *   5. 프로필의 이름/휴대폰번호/생년월일/성별을 세션에 저장된 기대값과 비교하여 검증 처리
 *   6. 프론트엔드로 리디렉션 (성공/실패 + sessionId)
 *
 * 참고: 카카오 동의항목 중 이름/전화번호/생일/출생연도/성별은 "선택 동의" 항목이며,
 * 카카오 디벨로퍼스 콘솔에서 활성화되어 있어야 실제 값이 내려온다.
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

const KAKAO_CLIENT_ID = process.env.KAKAO_CLIENT_ID;
const KAKAO_CLIENT_SECRET = process.env.KAKAO_CLIENT_SECRET;

const KAKAO_SCOPE = "profile_nickname,gender,birthday,birthyear,phone_number";

// 프록시를 거치면 원래 host/proto가 유실되므로(Vite dev proxy는 x-forwarded-* 를 채우지 않음),
// naver.ts와 동일한 방식으로 공개 도메인을 고정한다.
// 카카오 디벨로퍼스의 "Redirect URI"에는 이 값과 정확히 일치하는 주소를 등록해야 한다.
const APP_DOMAIN = process.env.APP_DOMAIN ?? process.env.REPLIT_DEV_DOMAIN ?? "verifyme.kr";

const StartBody = z.object({
  name: z.string().min(1),
  phone: z.string().min(10).max(11),
  /** YYYYMMDD (8자리) */
  birthdate: z.string().regex(/^\d{8}$/),
  gender: z.enum(["M", "F"]),
  /** 콜백 복귀 시 이동할 대시보드 탭 (기본: easy-auth). 통합 인증 테스트에서 호출 시 "unified" */
  returnTab: z.enum(["easy-auth", "unified"]).optional(),
  /** true면 팝업 창 로그인 흐름으로 진행 (전체 페이지 리디렉션 대신). */
  popup: z.boolean().optional(),
});

/** 카카오 프로필의 "male"/"female" 표기를 verification_sessions.verified_gender 컬럼 값으로 변환 */
function normalizeGender(kakaoGender: string | undefined): "male" | "female" | "unknown" {
  if (kakaoGender === "male") return "male";
  if (kakaoGender === "female") return "female";
  return "unknown";
}

/** 카카오 프로필의 "male"/"female" 표기를 세션 입력값("M"/"F")과 동일한 형식으로 변환 */
function toMF(kakaoGender: string | undefined): "M" | "F" | null {
  if (kakaoGender === "male") return "M";
  if (kakaoGender === "female") return "F";
  return null;
}

function getCallbackUrl(req: Request): string {
  const prefix = req.originalUrl.startsWith("/api/") ? "/api" : "";
  return `https://${APP_DOMAIN}${prefix}/v1/verify/kakao/callback`;
}

function normalizePhone(raw: string | undefined | null): string {
  return (raw ?? "").replace(/[^0-9]/g, "");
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

// ---------------------------------------------------------------------------
// POST /v1/verify/kakao/start
// ---------------------------------------------------------------------------
router.post("/v1/verify/kakao/start", requireJwt, async (req: AuthRequest, res) => {
  if (!KAKAO_CLIENT_ID) {
    res.status(503).json({ error: "카카오 로그인이 아직 설정되지 않았습니다 (KAKAO_CLIENT_ID 누락)" });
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
    method: "kakao",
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

  // QR 로그인 URL: 카카오 authorize URL을 accounts.kakao.com/qr_login/ 페이지로 래핑.
  // qr_login 페이지는 카카오톡 QR 스캔으로 바로 로그인할 수 있는 전용 페이지다.
  const innerAuthorizeUrl =
    "https://kauth.kakao.com/oauth/authorize" +
    `?response_type=code` +
    `&client_id=${encodeURIComponent(KAKAO_CLIENT_ID)}` +
    `&redirect_uri=${encodeURIComponent(callbackUrl)}` +
    `&state=${encodeURIComponent(state)}` +
    `&scope=${encodeURIComponent(KAKAO_SCOPE)}` +
    `&through_account=true`;

  const authUrl =
    "https://accounts.kakao.com/qr_login/" +
    `?append_stay_signed_in=false` +
    `&continue=${encodeURIComponent(innerAuthorizeUrl)}` +
    `&lang=ko` +
    `&showHeader=false` +
    `&stay_signed_in=false`;

  res.status(202).json({
    sessionId,
    authUrl,
    expiresAt: expiresAt.toISOString(),
  });
});

// ---------------------------------------------------------------------------
// GET /v1/verify/kakao/callback  (공개 — 카카오가 브라우저를 리디렉션)
// ---------------------------------------------------------------------------
router.get("/v1/verify/kakao/callback", async (req, res) => {
  const calledAt = Date.now();
  const code = String(req.query["code"] ?? "");
  const state = String(req.query["state"] ?? "");
  const kakaoError = req.query["error"] as string | undefined;

  const apiPrefix = req.originalUrl.startsWith("/api/") ? "/api" : "";
  const apiBase = `https://${APP_DOMAIN}${apiPrefix}`;

  // 프론트엔드로 돌려보낼 기본 경로 (대시보드 간편인증 탭).
  // 세션 metadata의 returnTab에 따라 "통합 인증 테스트" 탭으로 재조정될 수 있다.
  let redirectBase = "/dashboard?tab=easy-auth&method=kakao";

  if (kakaoError || !code || !state) {
    res.redirect(popupDonePath(apiBase, `${redirectBase}&naver_result=error`));
    return;
  }

  const sessions = await db
    .select()
    .from(verificationSessionsTable)
    .where(eq(verificationSessionsTable.method, "kakao"));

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
    redirectBase = "/dashboard?tab=unified&method=kakao";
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
      kakao_account?: {
        profile?: { nickname?: string; profile_image_url?: string };
        email?: string;
        name?: string;
        gender?: "male" | "female";
        birthday?: string; // MMDD
        birthyear?: string; // YYYY
        phone_number?: string;
      };
    };

    if (!profileData.id) {
      throw new Error("PROFILE_FETCH_FAILED");
    }

    const p = profileData.kakao_account ?? {};
    const kakaoPhone = normalizeKakaoPhone(p.phone_number);
    const kakaoBirthdate = p.birthyear && p.birthday ? `${p.birthyear}${p.birthday}` : "";

    // 카카오는 "이름" 동의항목이 승인·동의되어 있어도, 계정이 실명인증(카카오페이/카카오톡
    // 인증서 등)을 완료하지 않았으면 이름 값 자체를 내려주지 않는다(필드 부재). 이 경우
    // "불일치"로 취급하지 않고 이름 검증을 건너뛴다.
    // 검증 기준: 휴대폰번호 + 생년월일이 일치하면 성공. 이름/성별 불일치는 허용.
    const hasKakaoName = !!p.name;
    const nameSkipped = !hasKakaoName;
    const nameMatch = nameSkipped ? true : p.name!.trim() === (meta.expectedName ?? "").trim();
    const phoneMatch = !!kakaoPhone && kakaoPhone === dbSession.phone;
    const birthdateMatch = !!kakaoBirthdate && kakaoBirthdate === (meta.expectedBirthdate ?? "");
    const genderMatch = !!p.gender && toMF(p.gender) === (meta.expectedGender ?? "");
    // 핸드폰번호 + 생년월일 일치 시 성공 (이름/성별 불일치는 허용)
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
          hasKakaoName,
          hasKakaoPhone: !!kakaoPhone,
          hasKakaoBirthdate: !!kakaoBirthdate,
          hasKakaoGender: !!p.gender,
        },
        "카카오 본인확인 불일치 (전화번호 또는 생년월일 불일치)",
      );
    }

    await db
      .update(verificationSessionsTable)
      .set({
        status: verified ? "verified" : "failed",
        verifiedAt: verified ? new Date() : undefined,
        verifiedName: p.name ?? null,
        verifiedBirthdate: kakaoBirthdate || null,
        verifiedGender: normalizeGender(p.gender),
        metadata: JSON.stringify({
          ...meta,
          nameMatch,
          nameSkipped,
          phoneMatch,
          birthdateMatch,
          genderMatch,
          error: verified ? undefined : "MISMATCH",
          // 실패 원인 진단용: 카카오가 해당 필드 자체를 내려줬는지(hasX) 여부.
          // 예) hasName=false면 "불일치"가 아니라 계정에 실명인증 정보 자체가 없는 것(이 경우
          // nameSkipped=true이며 이름 검증 없이 나머지 3개 항목만으로 verified 처리될 수 있다).
          diagnostics: {
            hasName: hasKakaoName,
            hasPhone: !!kakaoPhone,
            hasBirthdate: !!kakaoBirthdate,
            hasGender: !!p.gender,
            rawName: p.name ?? null,
          },
          profile: {
            nickname: p.profile?.nickname ?? null,
            email: p.email ?? null,
            profileImage: p.profile?.profile_image_url ?? null,
            gender: toMF(p.gender),
            age: null,
          },
        }),
      })
      .where(eq(verificationSessionsTable.id, dbSession.id));

    const target = `${redirectBase}&naver_result=${verified ? "success" : "mismatch"}&sessionId=${dbSession.id}`;

    if (isPopup) {
      const elapsedMs = calledAt - new Date(dbSession.createdAt).getTime();
      const wasFreshLogin = elapsedMs >= POPUP_FRESH_LOGIN_THRESHOLD_MS;
      logger.info({ sessionId: dbSession.id, elapsedMs, wasFreshLogin }, "카카오 팝업 로그인 경과시간 판정");
      if (wasFreshLogin && KAKAO_CLIENT_ID) {
        // 팝업에서 실제로 새로 로그인한 것으로 추정 → 완료 후 카카오 로그인 세션을 로그아웃시켜,
        // 이 테스트 때문에 사용자의 브라우저가 로그인된 상태로 남지 않도록 한다.
        // logout_redirect_uri는 Kakao 콘솔에 고정 경로로 등록되어야 함.
        // query string이 달라지는 popupDonePath를 직접 쓰면 KOE007 발생.
        // 대신 sessionId만 붙인 고정 경로(/logout-done)를 사용하고, 거기서 DB 조회해 redirect.
        const logoutDoneUrl = `${apiBase}/v1/verify/kakao/logout-done?sessionId=${encodeURIComponent(dbSession.id)}`;
        const logoutUrl =
          "https://kauth.kakao.com/oauth/logout" +
          `?client_id=${encodeURIComponent(KAKAO_CLIENT_ID)}` +
          `&logout_redirect_uri=${encodeURIComponent(logoutDoneUrl)}`;
        res.redirect(logoutUrl);
        return;
      }
    }
    res.redirect(popupDonePath(apiBase, target));
  } catch (err: unknown) {
    const errMsg = err instanceof Error ? err.message : String(err);
    logger.error({ sessionId: dbSession.id, errMsg }, "카카오 OAuth 콜백 실패");
    await db
      .update(verificationSessionsTable)
      .set({ status: "failed", metadata: JSON.stringify({ ...meta, error: "AUTOMATION_ERROR", detail: errMsg }) })
      .where(eq(verificationSessionsTable.id, dbSession.id))
      .catch(() => {});
    res.redirect(popupDonePath(apiBase, `${redirectBase}&naver_result=error&sessionId=${dbSession.id}`));
  }
});

// ---------------------------------------------------------------------------
// GET /v1/verify/kakao/logout-done
// 카카오 로그아웃 후 리다이렉트 받는 고정 경로.
// Kakao 콘솔에 등록된 URI: https://verify.me.kr/api/v1/verify/kakao/logout-done
// (query string 제외한 base URL만 등록 — Kakao는 query string 무시하고 path만 비교)
// sessionId query param으로 DB 조회 → popupDonePath로 최종 redirect.
// ---------------------------------------------------------------------------
router.get("/v1/verify/kakao/logout-done", async (req, res) => {
  const apiPrefix = req.originalUrl.startsWith("/api/") ? "/api" : "";
  const apiBase = `https://${APP_DOMAIN}${apiPrefix}`;
  const sessionId = String(req.query["sessionId"] ?? "");

  if (!sessionId.match(/^[0-9a-f-]{36}$/i)) {
    res.redirect(popupDonePath(apiBase, "/dashboard?tab=easy-auth&method=kakao&naver_result=error"));
    return;
  }

  const sessions = await db
    .select()
    .from(verificationSessionsTable)
    .where(eq(verificationSessionsTable.id, sessionId))
    .catch(() => []);

  const session = sessions[0];
  if (!session) {
    res.redirect(popupDonePath(apiBase, "/dashboard?tab=easy-auth&method=kakao&naver_result=error&sessionId=" + sessionId));
    return;
  }

  let returnTab = "easy-auth";
  try {
    const m = JSON.parse(session.metadata ?? "{}") as { returnTab?: string };
    if (m.returnTab) returnTab = m.returnTab;
  } catch { /* ignore */ }

  const result =
    session.status === "verified" ? "success" :
    session.status === "failed" ? "mismatch" : "error";

  const target = `/dashboard?tab=${returnTab}&method=kakao&naver_result=${result}&sessionId=${sessionId}`;
  res.redirect(popupDonePath(apiBase, target));
});

// ---------------------------------------------------------------------------
// GET /v1/verify/kakao/status/:sessionId
// ---------------------------------------------------------------------------
router.get("/v1/verify/kakao/status/:sessionId", requireJwt, async (req: AuthRequest, res) => {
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
        notInArray(verificationSessionsTable.method, ["naver", "kakao"]),
      ),
    )
    .limit(1);

  res.json({
    sessionId,
    status: isExpired && dbSession.status === "pending" ? "expired" : dbSession.status,
    name: dbSession.verifiedName ?? null,
    birthdate: dbSession.verifiedBirthdate ?? null,
    gender: dbSession.verifiedGender ?? null,
    verifiedAt: dbSession.verifiedAt,
    memberType: idVerified ? "인증회원" : "일반회원",
    error: (meta["error"] as string | undefined) ?? null,
    nameMatch: meta["nameMatch"] ?? null,
    nameSkipped: meta["nameSkipped"] ?? null,
    phoneMatch: meta["phoneMatch"] ?? null,
    birthdateMatch: meta["birthdateMatch"] ?? null,
    genderMatch: meta["genderMatch"] ?? null,
    profile: meta["profile"] ?? null,
  });
});

export default router;
