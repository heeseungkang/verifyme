/**
 * "네이버 본인인증" — 2단계 체인 플로우.
 *
 * 네이버 "본인인증(인증서)" 전용 앱(NAVER_IDVERIFY_CLIENT_ID/SECRET)은 사용자에게
 * "네이버 인증서로 인증해 주세요" 화면을 띄워 강화된 본인확인을 요구하지만, 이 앱은
 * 네이버 개발자센터의 "제공 정보 선택"에 이름/휴대전화번호/생일/출생연도 항목 자체가
 * 없어 `/v1/nid/me` 프로필 조회로는 그 값들을 절대 받을 수 없다 (네이버 프로필 필드는
 * "code를 발급한 그 앱"의 권한 설정에 묶여 있다 — 앱 사이에 공유되지 않음).
 *
 * 그래서 아래 두 단계를 이어 붙인다:
 *   1단계: NAVER_IDVERIFY_CLIENT_ID로 인증서 인증 (본인확인 강화 단계, 프로필 조회 없음)
 *   2단계: 1단계 성공 시 곧바로 NAVER_CLIENT_ID(로그인 앱)로 다시 authorize →
 *          그 앱 토큰으로 `/v1/nid/me`를 조회해 이름/휴대폰/생년월일을 매칭한다.
 *
 * 사용자 입장에서는 네이버 화면이 연속으로 두 번 뜬다 (인증서 인증 → 로그인 동의).
 *
 * POST /v1/verify/naver-idverify/start              — 세션 생성 + 1단계 authorize URL 발급 (JWT 필요)
 * GET  /v1/verify/naver-idverify/callback            — 1단계 콜백 (공개) → 2단계 authorize로 재리디렉션
 * GET  /v1/verify/naver-idverify/profile-callback     — 2단계 콜백 (공개, 로그인 앱) → 프로필 매칭
 * GET  /v1/verify/naver-idverify/status/:sessionId    — 세션 상태 폴링 (JWT 필요)
 */

import { Router, type Request } from "express";
import { z } from "zod";
import crypto from "crypto";
import { eq } from "drizzle-orm";
import { db, verificationSessionsTable } from "@workspace/db";
import { requireJwt, type AuthRequest } from "../middlewares/requireJwt";
import { logger } from "../lib/logger";

const router = Router();

// 1단계: 네이버 "본인인증(인증서)" 전용 앱
const NAVER_IDVERIFY_CLIENT_ID = process.env.NAVER_IDVERIFY_CLIENT_ID;
const NAVER_IDVERIFY_CLIENT_SECRET = process.env.NAVER_IDVERIFY_CLIENT_SECRET;

// 2단계: 네이버 "로그인" 앱 (이름/휴대폰/생년월일 프로필 조회는 이 앱으로만 가능)
const NAVER_CLIENT_ID = process.env.NAVER_CLIENT_ID;
const NAVER_CLIENT_SECRET = process.env.NAVER_CLIENT_SECRET;

// 네이버 개발자센터 Callback URL에는 이 값들과 정확히 일치하는 주소를 등록해야 한다
// (운영은 /api 접두사가 붙는다 — prod-routing-api-server 참고).
// - "네이버 본인인증" 앱(NAVER_IDVERIFY_CLIENT_ID)   → getIdverifyCallbackUrl() 값
// - "네이버 로그인" 앱(NAVER_CLIENT_ID)               → getProfileCallbackUrl() 값 (로그인 앱에 추가 등록 필요)
const APP_DOMAIN = process.env.APP_DOMAIN ?? process.env.REPLIT_DEV_DOMAIN ?? "verifyme.kr";

const StartBody = z.object({
  name: z.string().min(1),
  phone: z.string().min(10).max(11),
  /** YYYYMMDD (8자리) */
  birthdate: z.string().regex(/^\d{8}$/),
  /** 네이버 프로필 gender 필드 표기와 동일: "M" | "F" */
  gender: z.enum(["M", "F"]),
});

/** 네이버 프로필의 "M"/"F"/"U" 표기를 verification_sessions.verified_gender 컬럼 값으로 변환 */
function normalizeGender(naverGender: string | undefined): "male" | "female" | "unknown" {
  if (naverGender === "M") return "male";
  if (naverGender === "F") return "female";
  return "unknown";
}

function getIdverifyCallbackUrl(req: Request): string {
  const prefix = req.originalUrl.startsWith("/api/") ? "/api" : "";
  return `https://${APP_DOMAIN}${prefix}/v1/verify/naver-idverify/callback`;
}

function getProfileCallbackUrl(req: Request): string {
  const prefix = req.originalUrl.startsWith("/api/") ? "/api" : "";
  return `https://${APP_DOMAIN}${prefix}/v1/verify/naver-idverify/profile-callback`;
}

function normalizePhone(raw: string | undefined | null): string {
  return (raw ?? "").replace(/[^0-9]/g, "");
}

type SessionMeta = {
  state?: string;
  state2?: string;
  expectedName?: string;
  expectedBirthdate?: string;
  expectedGender?: string;
  idverifyVerified?: boolean;
  [key: string]: unknown;
};

async function findSessionByStateField(
  field: "state" | "state2",
  value: string,
): Promise<typeof verificationSessionsTable.$inferSelect | undefined> {
  const sessions = await db
    .select()
    .from(verificationSessionsTable)
    .where(eq(verificationSessionsTable.method, "naver_idverify"));

  return sessions.find((s) => {
    if (!s.metadata) return false;
    try {
      return (JSON.parse(s.metadata) as SessionMeta)[field] === value;
    } catch {
      return false;
    }
  });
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
  if (!NAVER_CLIENT_ID || !NAVER_CLIENT_SECRET) {
    res.status(503).json({
      error: "네이버 본인인증 2단계(프로필 조회)에 필요한 로그인 앱 설정이 없습니다 (NAVER_CLIENT_ID/SECRET 누락)",
    });
    return;
  }

  const parsed = StartBody.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message ?? "Invalid request" });
    return;
  }
  const { name, phone, birthdate, gender } = parsed.data;

  const sessionId = crypto.randomUUID();
  const state = crypto.randomBytes(16).toString("hex");
  // 인증서 인증 + 로그인 동의, 두 번의 왕복이 필요하므로 5분보다 여유를 둔다.
  const expiresAt = new Date(Date.now() + 10 * 60 * 1000);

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
      expectedGender: gender,
    } satisfies SessionMeta),
    expiresAt,
  });

  const callbackUrl = getIdverifyCallbackUrl(req);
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
// GET /v1/verify/naver-idverify/callback  (1단계, 공개 — 네이버 인증서 앱이 리디렉션)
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

  const dbSession = await findSessionByStateField("state", state);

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

  const meta = JSON.parse(dbSession.metadata ?? "{}") as SessionMeta;

  try {
    const callbackUrl = getIdverifyCallbackUrl(req);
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

    // 1단계는 "네이버 인증서로 본인확인 했다"는 사실만 증명한다 (프로필 조회 불가한 앱).
    // 곧바로 2단계(로그인 앱)로 넘어가 이름/휴대폰/생년월일을 조회한다.
    const state2 = crypto.randomBytes(16).toString("hex");
    const nextMeta: SessionMeta = { ...meta, idverifyVerified: true, state2 };

    await db
      .update(verificationSessionsTable)
      .set({ metadata: JSON.stringify(nextMeta) })
      .where(eq(verificationSessionsTable.id, dbSession.id));

    const profileCallbackUrl = getProfileCallbackUrl(req);
    const profileAuthUrl =
      "https://nid.naver.com/oauth2.0/authorize" +
      `?response_type=code` +
      `&client_id=${encodeURIComponent(NAVER_CLIENT_ID ?? "")}` +
      `&redirect_uri=${encodeURIComponent(profileCallbackUrl)}` +
      `&state=${encodeURIComponent(state2)}`;

    res.redirect(profileAuthUrl);
  } catch (err: unknown) {
    const errMsg = err instanceof Error ? err.message : String(err);
    logger.error({ sessionId: dbSession.id, errMsg }, "Naver 본인인증 1단계(인증서) 콜백 실패");
    await db
      .update(verificationSessionsTable)
      .set({ status: "failed", metadata: JSON.stringify({ ...meta, error: "IDVERIFY_STEP_FAILED", detail: errMsg }) })
      .where(eq(verificationSessionsTable.id, dbSession.id))
      .catch(() => {});
    res.redirect(`${redirectBase}&naver_result=error&sessionId=${dbSession.id}`);
  }
});

// ---------------------------------------------------------------------------
// GET /v1/verify/naver-idverify/profile-callback  (2단계, 공개 — 네이버 로그인 앱이 리디렉션)
// ---------------------------------------------------------------------------
router.get("/v1/verify/naver-idverify/profile-callback", async (req, res) => {
  const code = String(req.query["code"] ?? "");
  const state2 = String(req.query["state"] ?? "");
  const naverError = req.query["error"] as string | undefined;

  const redirectBase = "/dashboard?tab=easy-auth&method=naver_idverify";

  if (naverError || !code || !state2) {
    res.redirect(`${redirectBase}&naver_result=error`);
    return;
  }

  const dbSession = await findSessionByStateField("state2", state2);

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

  const meta = JSON.parse(dbSession.metadata ?? "{}") as SessionMeta;

  if (!meta.idverifyVerified) {
    res.redirect(`${redirectBase}&naver_result=error&reason=idverify_step_missing&sessionId=${dbSession.id}`);
    return;
  }

  try {
    const profileCallbackUrl = getProfileCallbackUrl(req);
    const tokenRes = await fetch(
      "https://nid.naver.com/oauth2.0/token" +
        `?grant_type=authorization_code` +
        `&client_id=${encodeURIComponent(NAVER_CLIENT_ID ?? "")}` +
        `&client_secret=${encodeURIComponent(NAVER_CLIENT_SECRET ?? "")}` +
        `&code=${encodeURIComponent(code)}` +
        `&state=${encodeURIComponent(state2)}` +
        `&redirect_uri=${encodeURIComponent(profileCallbackUrl)}`,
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

    res.redirect(
      `${redirectBase}&naver_result=${verified ? "success" : "mismatch"}&sessionId=${dbSession.id}`,
    );
  } catch (err: unknown) {
    const errMsg = err instanceof Error ? err.message : String(err);
    logger.error({ sessionId: dbSession.id, errMsg }, "Naver 본인인증 2단계(프로필) 콜백 실패");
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
    gender: dbSession.verifiedGender ?? null,
    verifiedAt: dbSession.verifiedAt,
    error: (meta["error"] as string | undefined) ?? null,
    nameMatch: meta["nameMatch"] ?? null,
    phoneMatch: meta["phoneMatch"] ?? null,
    birthdateMatch: meta["birthdateMatch"] ?? null,
    genderMatch: meta["genderMatch"] ?? null,
    profile: meta["profile"] ?? null,
  });
});

export default router;
