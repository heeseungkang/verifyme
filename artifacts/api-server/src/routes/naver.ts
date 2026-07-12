/**
 * 네이버 로그인 기반 "간편인증" (이름/전화번호/생년월일 검증)
 *
 * POST /v1/verify/naver/start          — 세션 생성 + 네이버 로그인 authorize URL 발급 (JWT 필요)
 * GET  /v1/verify/naver/callback       — 네이버 OAuth 콜백 (공개, state로 세션 조회, 헤더 인증 불가)
 * GET  /v1/verify/naver/status/:sessionId — 세션 상태 폴링 (JWT 필요)
 *
 * 흐름:
 *   1. 대시보드에서 이름/전화번호/생년월일을 입력하고 /start 호출 → 세션(state) 생성, authUrl 반환
 *   2. 브라우저를 authUrl로 리디렉션 → 사용자가 네이버 로그인 진행
 *   3. 네이버가 /callback으로 code+state와 함께 리디렉션
 *   4. code → access_token 교환 → 네이버 프로필(v1/nid/me) 조회
 *   5. 프로필의 이름/휴대폰번호/생년월일을 세션에 저장된 기대값과 비교하여 검증 처리
 *   6. 프론트엔드로 리디렉션 (성공/실패 + sessionId)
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

// 간편인증 OAuth 흐름은 NAVER_IDVERIFY_CLIENT_ID/SECRET 을 우선 사용한다.
// 네이버 인증서 앱(NAVER_IDVERIFY_CLIENT_ID)이 네이버 로그인도 지원하기 때문에
// 별도의 NAVER_CLIENT_ID/SECRET 없이 동일 앱으로 OAuth 인증 가능하다.
// NAVER_IDVERIFY_* 가 없는 경우 NAVER_CLIENT_* 로 폴백 (하위 호환).
const NAVER_CLIENT_ID =
  process.env.NAVER_IDVERIFY_CLIENT_ID || process.env.NAVER_CLIENT_ID;
const NAVER_CLIENT_SECRET =
  process.env.NAVER_IDVERIFY_CLIENT_SECRET || process.env.NAVER_CLIENT_SECRET;

// 프록시를 거치면 원래 host/proto가 유실되므로(Vite dev proxy는 x-forwarded-* 를 채우지 않음),
// 요청 헤더 대신 이메일 발송 로직(lib/email.ts)과 동일한 방식으로 공개 도메인을 고정한다.
// 네이버 개발자센터의 "Callback URL"에는 이 값과 정확히 일치하는 주소를 등록해야 한다.
const APP_DOMAIN = process.env.APP_DOMAIN ?? process.env.REPLIT_DEV_DOMAIN ?? "verifyme.kr";

const StartBody = z.object({
  name: z.string().min(1),
  phone: z.string().min(10).max(11),
  /** YYYYMMDD (8자리) */
  birthdate: z.string().regex(/^\d{8}$/),
  /** 네이버 프로필 gender 필드 표기와 동일: "M" | "F" */
  gender: z.enum(["M", "F"]),
  /** 콜백 복귀 시 이동할 대시보드 탭 (기본: easy-auth). 통합 인증 테스트에서 호출 시 "unified" */
  returnTab: z.enum(["easy-auth", "unified"]).optional(),
  /** true면 팝업 창 로그인 흐름으로 진행 (전체 페이지 리디렉션 대신). */
  popup: z.boolean().optional(),
});

/** 네이버 프로필의 "M"/"F"/"U" 표기를 verification_sessions.verified_gender 컬럼 값으로 변환 */
function normalizeGender(naverGender: string | undefined): "male" | "female" | "unknown" {
  if (naverGender === "M") return "male";
  if (naverGender === "F") return "female";
  return "unknown";
}

/**
 * 고정된 APP_DOMAIN 기준으로 콜백 URL을 구성한다 (요청 헤더의 host는 Vite dev
 * proxy를 거치면 localhost로 바뀌어 신뢰할 수 없다).
 * 이 값과 정확히 일치하는 URL이 네이버 개발자센터의 "Callback URL"에 등록되어 있어야 한다.
 */
function getCallbackUrl(req: Request): string {
  const prefix = req.originalUrl.startsWith("/api/") ? "/api" : "";
  return `https://${APP_DOMAIN}${prefix}/v1/verify/naver/callback`;
}

function normalizePhone(raw: string | undefined | null): string {
  return (raw ?? "").replace(/[^0-9]/g, "");
}

// ---------------------------------------------------------------------------
// POST /v1/verify/naver/start
// ---------------------------------------------------------------------------
router.post("/v1/verify/naver/start", requireJwt, async (req: AuthRequest, res) => {
  if (!NAVER_CLIENT_ID || !NAVER_CLIENT_SECRET) {
    res.status(503).json({ error: "네이버 로그인이 아직 설정되지 않았습니다 (NAVER_CLIENT_ID/SECRET 누락)" });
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
    method: "naver",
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

  // QR 로그인 URL: 네이버 authorize URL을 QR 페이지로 래핑.
  // QR 내부 authorize URL에는 locale/inapp_view/oauth_os 파라미터를 추가해야 한다.
  const innerAuthorizeUrl =
    "https://nid.naver.com/oauth2.0/authorize" +
    `?response_type=code` +
    `&state=${encodeURIComponent(state)}` +
    `&client_id=${encodeURIComponent(NAVER_CLIENT_ID)}` +
    `&redirect_uri=${encodeURIComponent(callbackUrl)}` +
    `&locale=ko_KR` +
    `&inapp_view=` +
    `&oauth_os=`;

  const authUrl =
    "https://nid.naver.com/nidlogin.login" +
    `?mode=qrcode` +
    `&url=${encodeURIComponent(innerAuthorizeUrl)}` +
    `&locale=ko_KR` +
    `&svctype=64` +
    `&client_id=${encodeURIComponent(NAVER_CLIENT_ID)}` +
    `&logintp=oauth2`;

  res.status(202).json({
    sessionId,
    authUrl,
    expiresAt: expiresAt.toISOString(),
  });
});

// ---------------------------------------------------------------------------
// GET /v1/verify/naver/callback  (공개 — 네이버가 브라우저를 리디렉션)
// ---------------------------------------------------------------------------
router.get("/v1/verify/naver/callback", async (req, res) => {
  const calledAt = Date.now();
  const code = String(req.query["code"] ?? "");
  const state = String(req.query["state"] ?? "");
  const naverError = req.query["error"] as string | undefined;

  const apiPrefix = req.originalUrl.startsWith("/api/") ? "/api" : "";
  const apiBase = `https://${APP_DOMAIN}${apiPrefix}`;

  // 프론트엔드로 돌려보낼 기본 경로 (대시보드 간편인증 탭).
  // 세션 metadata의 returnTab에 따라 "통합 인증 테스트" 탭으로 재조정될 수 있다.
  let redirectBase = "/dashboard?tab=easy-auth&method=naver";

  if (naverError || !code || !state) {
    // 팝업 여부를 아직 알 수 없으므로(세션 조회 전) 오프너 인지형 종료 페이지로 보낸다.
    res.redirect(popupDonePath(apiBase, `${redirectBase}&naver_result=error`));
    return;
  }

  const sessions = await db
    .select()
    .from(verificationSessionsTable)
    .where(eq(verificationSessionsTable.method, "naver"));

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
    redirectBase = "/dashboard?tab=unified&method=naver";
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
    const genderMatch = !!p.gender && p.gender === (meta.expectedGender ?? "");
    const verified = nameMatch && phoneMatch && birthdateMatch && genderMatch;

    await db
      .update(verificationSessionsTable)
      .set({
        status: verified ? "verified" : "failed",
        verifiedAt: verified ? new Date() : undefined,
        verifiedName: p.name ?? null,
        verifiedBirthdate: naverBirthdate || null,
        verifiedGender: normalizeGender(p.gender),
        metadata: JSON.stringify({
          ...meta,
          nameMatch,
          phoneMatch,
          birthdateMatch,
          genderMatch,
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

    const target = `${redirectBase}&naver_result=${verified ? "success" : "mismatch"}&sessionId=${dbSession.id}`;

    if (isPopup) {
      const elapsedMs = calledAt - new Date(dbSession.createdAt).getTime();
      const wasFreshLogin = elapsedMs >= POPUP_FRESH_LOGIN_THRESHOLD_MS;
      logger.info({ sessionId: dbSession.id, elapsedMs, wasFreshLogin }, "네이버 팝업 로그인 경과시간 판정");
      if (wasFreshLogin) {
        // 팝업에서 실제로 아이디/비번을 입력해 새로 로그인한 것으로 추정 → 완료 후 네이버 로그인
        // 세션 자체를 로그아웃시켜, 이 테스트 때문에 사용자의 브라우저가 그 네이버 계정에
        // 로그인된 상태로 남지 않도록 한다. (이미 로그인돼 있던 세션이면 건드리지 않는다.)
        const doneUrl = popupDonePath(apiBase, target);
        res.redirect(`https://nid.naver.com/nidlogin.logout?returl=${encodeURIComponent(doneUrl)}`);
        return;
      }
    }
    res.redirect(popupDonePath(apiBase, target));
  } catch (err: unknown) {
    const errMsg = err instanceof Error ? err.message : String(err);
    logger.error({ sessionId: dbSession.id, errMsg }, "Naver OAuth callback failed");
    await db
      .update(verificationSessionsTable)
      .set({ status: "failed", metadata: JSON.stringify({ ...meta, error: "AUTOMATION_ERROR", detail: errMsg }) })
      .where(eq(verificationSessionsTable.id, dbSession.id))
      .catch(() => {});
    res.redirect(popupDonePath(apiBase, `${redirectBase}&naver_result=error&sessionId=${dbSession.id}`));
  }
});

// ---------------------------------------------------------------------------
// GET /v1/verify/naver/status/:sessionId
// ---------------------------------------------------------------------------
router.get("/v1/verify/naver/status/:sessionId", requireJwt, async (req: AuthRequest, res) => {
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
    phoneMatch: meta["phoneMatch"] ?? null,
    birthdateMatch: meta["birthdateMatch"] ?? null,
    genderMatch: meta["genderMatch"] ?? null,
    profile: meta["profile"] ?? null,
  });
});

export default router;
