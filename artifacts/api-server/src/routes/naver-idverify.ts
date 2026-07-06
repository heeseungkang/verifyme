/**
 * "네이버 본인인증" — 네이버 인증서 Profile 방식 서버-서버 API.
 *
 * 이전에는 NAVER_IDVERIFY_CLIENT_ID 앱이 "네이버 인증서" 서비스 승인 전이라, OAuth
 * authorize/token만으로 "인증서 인증했다"는 사실만 확인하고 로그인 앱(NAVER_CLIENT_ID)의
 * 프로필 조회로 이름/휴대폰/생년월일을 대신 받아오는 2단계 우회책을 썼다.
 *
 * 이제 네이버가 NAVER_IDVERIFY_CLIENT_ID 앱에 실제 "네이버 인증서" 서비스를 승인·활성화했으므로,
 * 아래처럼 진짜 인증서 API(인증 요청 → 인증 상태 조회 → 인증 결과 조회, 모두 서버-서버 REST 호출,
 * lib/naver-cert.ts)로 완전히 교체한다. OAuth 리다이렉트/콜백은 더 이상 없다 — 사용자는 네이버앱
 * 푸시 알림으로 인증서 인증을 완료하고, 이 화면은 결과가 나올 때까지 상태를 폴링만 한다.
 * (네이버 로그인 앱 NAVER_CLIENT_ID/SECRET은 이 플로우에서 더 이상 쓰지 않는다.)
 *
 * 스펙 출처: 네이버 인증서 간편인증 연동 가이드 V3.3.0(Profile 방식) — 대외비.
 *
 * POST /v1/verify/naver-idverify/start              — 세션 생성 + 네이버 인증 요청 API 호출 (JWT 필요)
 * GET  /v1/verify/naver-idverify/status/:sessionId    — 상태 폴링, 완료 시 결과 조회 API를 1회 호출 (JWT 필요)
 */

import { Router, type Request } from "express";
import { z } from "zod";
import crypto from "crypto";
import { eq } from "drizzle-orm";
import { db, verificationSessionsTable } from "@workspace/db";
import { requireJwt, type AuthRequest } from "../middlewares/requireJwt";
import { logger } from "../lib/logger";
import {
  requestAuth,
  getAuthStatus,
  getAuthResult,
  NaverCertTunnelUnavailableError,
  type DeviceCode,
} from "../lib/naver-cert";

const router = Router();

const NAVER_IDVERIFY_CLIENT_ID = process.env.NAVER_IDVERIFY_CLIENT_ID;
const NAVER_IDVERIFY_CLIENT_SECRET = process.env.NAVER_IDVERIFY_CLIENT_SECRET;

const StartBody = z.object({
  name: z.string().min(1),
  phone: z.string().min(10).max(11),
  /** YYYYMMDD (8자리) */
  birthdate: z.string().regex(/^\d{8}$/),
  /** 네이버 프로필 gender 필드 표기와 동일: "M" | "F" */
  gender: z.enum(["M", "F"]),
});

/** 네이버 프로필의 "M"/"F" 표기를 verification_sessions.verified_gender 컬럼 값으로 변환 */
function normalizeGender(naverGender: string | undefined): "male" | "female" | "unknown" {
  if (naverGender === "M") return "male";
  if (naverGender === "F") return "female";
  return "unknown";
}

function normalizePhone(raw: string | undefined | null): string {
  return (raw ?? "").replace(/[^0-9]/g, "");
}

function detectDeviceCode(req: Request): DeviceCode {
  const ua = req.headers["user-agent"] ?? "";
  if (/iPad|Tablet/i.test(ua)) return "TB";
  if (/Mobi|Android|iPhone/i.test(ua)) return "MO";
  return "PC";
}

type SessionMeta = {
  expectedName?: string;
  expectedBirthdate?: string;
  expectedGender?: string;
  txId?: string;
  lastCheckedAt?: string;
  error?: string;
  detail?: string;
  nameMatch?: boolean;
  phoneMatch?: boolean;
  birthdateMatch?: boolean;
  genderMatch?: boolean;
  ci?: string | null;
  [key: string]: unknown;
};

// 세션당 인증 결과 조회 API는 완료 후 딱 1번만 호출 가능하다 — 동시 폴링 요청이 겹치면
// 두 번째 호출이 invalid_tx_id로 실패하므로, 프로세스 내에서 세션별 단일 비행으로 막는다.
const pollInFlight = new Map<string, Promise<void>>();

const STATUS_POLL_MIN_INTERVAL_MS = 3000;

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
  const { name, phone, birthdate, gender } = parsed.data;

  const sessionId = crypto.randomUUID();
  const expiresAt = new Date(Date.now() + 10 * 60 * 1000);

  try {
    const { txId } = await requestAuth({
      clientId: NAVER_IDVERIFY_CLIENT_ID,
      clientSecret: NAVER_IDVERIFY_CLIENT_SECRET,
      realName: name,
      birthday: birthdate,
      mobile: phone,
      deviceCode: detectDeviceCode(req),
    });

    await db.insert(verificationSessionsTable).values({
      id: sessionId,
      userId: req.userId!,
      method: "naver_idverify",
      status: "pending",
      phone: normalizePhone(phone),
      metadata: JSON.stringify({
        expectedName: name,
        expectedBirthdate: birthdate,
        expectedGender: gender,
        txId,
      } satisfies SessionMeta),
      expiresAt,
    });

    res.status(202).json({
      sessionId,
      status: "pending",
      expiresAt: expiresAt.toISOString(),
    });
  } catch (err: unknown) {
    if (err instanceof NaverCertTunnelUnavailableError) {
      logger.error("네이버 본인인증 요청 실패 — SSH 터널(고정 IP) 미준비");
      res.status(503).json({
        error: "네이버 본인인증 연결이 준비되지 않았습니다. 잠시 후 다시 시도해주세요.",
      });
      return;
    }
    const errMsg = err instanceof Error ? err.message : String(err);
    logger.error({ errMsg }, "네이버 본인인증 인증 요청 API 실패");

    if (errMsg === "not_exist_user") {
      res.status(400).json({
        error: "입력하신 이름·휴대폰번호·생년월일과 일치하는 네이버 계정을 찾을 수 없습니다. 정보를 확인해주세요.",
      });
      return;
    }

    const naverError =
      errMsg === "not_allowed_address"
        ? "네이버에 등록되지 않은 서버 IP입니다 (인증서 API ACL 확인 필요)"
        : errMsg === "not_allowed_client"
          ? "네이버 인증서 애플리케이션 승인이 아직 완료되지 않았습니다"
          : "네이버 본인인증 요청에 실패했습니다";
    res.status(502).json({ error: naverError });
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

  if (new Date() > new Date(dbSession.expiresAt) && dbSession.status === "pending") {
    await db
      .update(verificationSessionsTable)
      .set({ status: "expired" })
      .where(eq(verificationSessionsTable.id, dbSession.id))
      .catch(() => {});
    dbSession.status = "expired";
  }

  if (dbSession.status === "pending" && NAVER_IDVERIFY_CLIENT_ID && NAVER_IDVERIFY_CLIENT_SECRET) {
    await pollNaverStatus(dbSession, NAVER_IDVERIFY_CLIENT_ID, NAVER_IDVERIFY_CLIENT_SECRET);
  }

  const [fresh] = await db
    .select()
    .from(verificationSessionsTable)
    .where(eq(verificationSessionsTable.id, sessionId))
    .limit(1);
  const finalSession = fresh ?? dbSession;

  const meta = finalSession.metadata ? (JSON.parse(finalSession.metadata) as SessionMeta) : {};

  res.json({
    sessionId,
    status: finalSession.status,
    name: finalSession.verifiedName ?? null,
    birthdate: finalSession.verifiedBirthdate ?? null,
    gender: finalSession.verifiedGender ?? null,
    verifiedAt: finalSession.verifiedAt,
    error: meta.error ?? null,
    nameMatch: meta.nameMatch ?? null,
    phoneMatch: meta.phoneMatch ?? null,
    birthdateMatch: meta.birthdateMatch ?? null,
    genderMatch: meta.genderMatch ?? null,
  });
});

/**
 * 세션의 txId로 네이버 인증 상태를 확인하고, 완료(success)됐으면 결과 조회 API를 1회 호출해
 * DB에 최종 검증 결과를 반영한다. 3초 미만 간격의 재호출은 스킵하고, 동시 호출은 세션별
 * 단일 비행으로 직렬화한다.
 */
async function pollNaverStatus(
  dbSession: typeof verificationSessionsTable.$inferSelect,
  clientId: string,
  clientSecret: string,
): Promise<void> {
  const meta = dbSession.metadata ? (JSON.parse(dbSession.metadata) as SessionMeta) : {};
  const txId = meta.txId;
  if (!txId) return;

  const lastChecked = meta.lastCheckedAt ? new Date(meta.lastCheckedAt).getTime() : 0;
  if (Date.now() - lastChecked < STATUS_POLL_MIN_INTERVAL_MS) return;

  const existing = pollInFlight.get(dbSession.id);
  if (existing) {
    await existing;
    return;
  }

  const task = (async () => {
    try {
      const authStatus = await getAuthStatus(clientId, clientSecret, txId);

      if (authStatus === "pending") {
        await db
          .update(verificationSessionsTable)
          .set({ metadata: JSON.stringify({ ...meta, lastCheckedAt: new Date().toISOString() }) })
          .where(eq(verificationSessionsTable.id, dbSession.id));
        return;
      }

      if (authStatus === "cancel") {
        await db
          .update(verificationSessionsTable)
          .set({
            status: "failed",
            metadata: JSON.stringify({
              ...meta,
              error: "USER_CANCELLED",
              lastCheckedAt: new Date().toISOString(),
            }),
          })
          .where(eq(verificationSessionsTable.id, dbSession.id));
        return;
      }

      // authStatus === "success" → 결과 조회 API는 완료 후 딱 1번만 호출 가능하다.
      const result = await getAuthResult(clientId, clientSecret, txId);
      const p = result.profile ?? {};
      const naverPhone = normalizePhone(p.mobile ?? p.mobileE164);
      const naverBirthdate = p.birthYear && p.birthDate ? `${p.birthYear}${p.birthDate}` : "";

      const nameMatch = !!p.name && p.name.trim() === (meta.expectedName ?? "").trim();
      const phoneMatch = naverPhone === dbSession.phone;
      const birthdateMatch = naverBirthdate === (meta.expectedBirthdate ?? "");
      const genderMatch = !!p.gender && p.gender === (meta.expectedGender ?? "");
      const verified =
        result.authResult === "success" && nameMatch && phoneMatch && birthdateMatch && genderMatch;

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
            ci: p.ci ?? null,
            error: verified ? undefined : "MISMATCH",
            lastCheckedAt: new Date().toISOString(),
          } satisfies SessionMeta),
        })
        .where(eq(verificationSessionsTable.id, dbSession.id));
    } catch (err: unknown) {
      const errMsg = err instanceof Error ? err.message : String(err);
      logger.error({ sessionId: dbSession.id, errMsg }, "네이버 본인인증 상태/결과 조회 실패");
      await db
        .update(verificationSessionsTable)
        .set({
          status: "failed",
          metadata: JSON.stringify({ ...meta, error: "AUTOMATION_ERROR", detail: errMsg }),
        })
        .where(eq(verificationSessionsTable.id, dbSession.id))
        .catch(() => {});
    } finally {
      pollInFlight.delete(dbSession.id);
    }
  })();

  pollInFlight.set(dbSession.id, task);
  await task;
}

export default router;
