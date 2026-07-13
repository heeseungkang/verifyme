/**
 * 카카오페이 로그인 기반 본인인증 (kakaopay.com 별도 앱)
 *
 * POST /v1/verify/kakaopay/start        — 세션 생성 + KakaoPay authorize URL 발급 (JWT 필요)
 * GET  /v1/verify/kakaopay/callback     — OAuth 콜백 (공개, state로 세션 조회)
 * GET  /v1/verify/kakaopay/status/:id  — 세션 상태 폴링 (JWT 필요)
 *
 * 흐름:
 *   1. 사용자가 이름/전화번호/생년월일/성별 입력 후 /start 호출 → 세션 생성, authUrl 반환
 *   2. 브라우저를 authUrl로 리디렉션 → 사용자가 카카오페이 로그인 진행
 *   3. kauth.kakao.com이 /callback으로 code+state와 함께 리디렉션
 *   4. code → access_token 교환 → api.kakaopay.com/v1/user/info 사용자 정보 조회
 *   5. 이름/전화번호/생년월일/성별 비교 검증, CI(kakao_pay_ci) 저장
 *   6. 프론트엔드로 리디렉션 (성공/실패 + sessionId)
 *
 * 카카오페이 로그인은 developers.kakaopay.com에서 별도 앱 등록 필요.
 * 인증 서버는 kauth.kakao.com(카카오 공통)을 사용하지만, client_id와 scope는 카카오페이 전용이다.
 * CI(kakao_pay_ci)는 카카오페이 비즈니스 파트너 심사 후 제공된다.
 *
 * 환경변수:
 *   KAKAOPAY_CLIENT_ID     — developers.kakaopay.com 앱의 Client ID
 *   KAKAOPAY_CLIENT_SECRET — developers.kakaopay.com 앱의 Client Secret (Secret key)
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

/**
 * 카카오 로그인 scope (developers.kakao.com 앱, REST API 키 기준)
 * - birthday: 생일 MMDD, birthyear: 출생연도 YYYY → 합쳐서 YYYYMMDD 비교
 * - birthdate / kakao_pay_ci 는 developers.kakaopay.com 전용 scope → 일반 앱에서 KOE205
 */
const KAKAOPAY_SCOPE = "name phone_number birthday birthyear gender";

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

// ---------------------------------------------------------------------------
// POST /v1/verify/kakaopay/start
// ---------------------------------------------------------------------------
router.post("/v1/verify/kakaopay/start", requireJwt, async (req: AuthRequest, res) => {
  if (!KAKAOPAY_CLIENT_ID) {
    res.status(503).json({ error: "카카오페이 로그인이 설정되지 않았습니다 (KAKAOPAY_CLIENT_ID 누락)" });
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

  // QR 로그인 URL: 카카오페이 authorize URL을 accounts.kakao.com/qr_login/ 페이지로 래핑.
  const innerAuthorizeUrl =
    "https://kauth.kakao.com/oauth/authorize" +
    `?response_type=code` +
    `&client_id=${encodeURIComponent(KAKAOPAY_CLIENT_ID)}` +
    `&redirect_uri=${encodeURIComponent(callbackUrl)}` +
    `&state=${encodeURIComponent(state)}` +
    `&scope=${encodeURIComponent(KAKAOPAY_SCOPE)}`;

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
// GET /v1/verify/kakaopay/callback  (공개 — kauth.kakao.com이 브라우저를 리디렉션)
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

    // 1. code → access_token 교환
    const tokenRes = await fetch("https://kauth.kakao.com/oauth/token", {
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
    const tokenData = (await tokenRes.json()) as { access_token?: string; error?: string; error_description?: string };
    if (!tokenData.access_token) {
      throw new Error(tokenData.error ?? "TOKEN_EXCHANGE_FAILED");
    }

    // 2. 카카오 사용자 정보 조회 (kapi.kakao.com/v2/user/me — developers.kakao.com 앱)
    //    birthdate 없음: birthyear(YYYY) + birthday(MMDD) 를 합쳐 YYYYMMDD로 비교.
    const profileRes = await fetch("https://kapi.kakao.com/v2/user/me", {
      headers: { Authorization: `Bearer ${tokenData.access_token}` },
    });
    const profileRaw = (await profileRes.json()) as {
      id?: number;
      kakao_account?: {
        name?: string;
        name_needs_agreement?: boolean;
        phone_number?: string;
        phone_number_needs_agreement?: boolean;
        birthday?: string;       // MMDD
        birthday_needs_agreement?: boolean;
        birthyear?: string;      // YYYY
        birthyear_needs_agreement?: boolean;
        gender?: "male" | "female";
        gender_needs_agreement?: boolean;
        ci?: string;
      };
    };

    if (!profileRaw.id) {
      throw new Error("PROFILE_FETCH_FAILED");
    }

    const acct = profileRaw.kakao_account ?? {};
    const kpPhone = normalizeKakaoPayPhone(acct.phone_number);
    // birthyear(YYYY) + birthday(MMDD) → YYYYMMDD
    const kpBirthdate =
      acct.birthyear && acct.birthday ? `${acct.birthyear}${acct.birthday}` : "";

    const hasName = !!acct.name;
    const nameSkipped = !hasName;
    const nameMatch = nameSkipped ? true : acct.name!.trim() === (meta.expectedName ?? "").trim();
    const phoneMatch = !!kpPhone && kpPhone === dbSession.phone;
    const birthdateMatch = !!kpBirthdate && kpBirthdate === (meta.expectedBirthdate ?? "");
    const genderMatch = !!acct.gender && toMF(acct.gender) === (meta.expectedGender ?? "");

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
          hasPhone: !!kpPhone,
          hasBirthdate: !!kpBirthdate,
          hasCi: !!acct.ci,
          birthyear: acct.birthyear,
          birthday: acct.birthday,
        },
        "카카오 본인확인 불일치",
      );
    }

    await db
      .update(verificationSessionsTable)
      .set({
        status: verified ? "verified" : "failed",
        verifiedAt: verified ? new Date() : undefined,
        verifiedName: acct.name ?? null,
        verifiedBirthdate: kpBirthdate || null,
        verifiedGender: normalizeGender(acct.gender),
        verifiedCi: acct.ci ?? null,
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
            hasPhone: !!kpPhone,
            hasBirthdate: !!kpBirthdate,
            hasGender: !!acct.gender,
            hasCi: !!acct.ci,
            birthyear: acct.birthyear ?? null,
            birthday: acct.birthday ?? null,
          },
        }),
      })
      .where(eq(verificationSessionsTable.id, dbSession.id));

    const target = `${redirectBase}&naver_result=${verified ? "success" : "mismatch"}&sessionId=${dbSession.id}`;

    if (isPopup) {
      const elapsedMs = calledAt - new Date(dbSession.createdAt).getTime();
      const wasFreshLogin = elapsedMs >= POPUP_FRESH_LOGIN_THRESHOLD_MS;
      logger.info({ sessionId: dbSession.id, elapsedMs, wasFreshLogin }, "카카오페이 팝업 로그인 경과시간 판정");
      if (wasFreshLogin && KAKAOPAY_CLIENT_ID) {
        // logout_redirect_uri는 Kakao 콘솔에 고정 경로로 등록되어야 함.
        // query string이 달라지는 popupDonePath를 직접 쓰면 KOE007 발생.
        // 대신 sessionId만 붙인 고정 경로(/logout-done)를 사용하고, 거기서 DB 조회해 redirect.
        const logoutDoneUrl = `${apiBase}/v1/verify/kakaopay/logout-done?sessionId=${encodeURIComponent(dbSession.id)}`;
        const logoutUrl =
          "https://kauth.kakao.com/oauth/logout" +
          `?client_id=${encodeURIComponent(KAKAOPAY_CLIENT_ID)}` +
          `&logout_redirect_uri=${encodeURIComponent(logoutDoneUrl)}`;
        res.redirect(logoutUrl);
        return;
      }
    }
    res.redirect(popupDonePath(apiBase, target));
  } catch (err: unknown) {
    const errMsg = err instanceof Error ? err.message : String(err);
    logger.error({ sessionId: dbSession.id, errMsg }, "카카오페이 OAuth 콜백 실패");
    await db
      .update(verificationSessionsTable)
      .set({ status: "failed", metadata: JSON.stringify({ ...JSON.parse(dbSession.metadata ?? "{}"), error: "AUTOMATION_ERROR", detail: errMsg }) })
      .where(eq(verificationSessionsTable.id, dbSession.id))
      .catch(() => {});
    res.redirect(popupDonePath(apiBase, `${redirectBase}&naver_result=error&sessionId=${dbSession.id}`));
  }
});

// ---------------------------------------------------------------------------
// GET /v1/verify/kakaopay/logout-done
// 카카오 로그아웃 후 리다이렉트 받는 고정 경로.
// Kakao 콘솔에 등록된 URI: https://verify.me.kr/api/v1/verify/kakaopay/logout-done
// (query string 제외한 base URL만 등록하면 됨 — Kakao는 query string 무시하고 path만 비교)
// sessionId query param으로 DB 조회 → popupDonePath로 최종 redirect.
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
