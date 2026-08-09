/**
 * Admin API routes — all require isAdmin=true AND admin IP whitelist
 *
 * GET  /admin/users                  — 모든 유저 목록
 * GET  /admin/users/:id/usage        — 특정 유저 사용량 요약
 * GET  /admin/stats                  — 시스템 전체 통계
 * PATCH /admin/users/:id/plan        — 유저 플랜 변경
 * PATCH /admin/users/:id/admin       — 어드민 권한 토글
 * GET  /admin/sessions               — 최근 인증 세션 목록
 * POST /admin/impersonate/:userId    — 특정 유저로 위장로그인 토큰 발급
 */

import { Router } from "express";
import crypto from "crypto";
import { db, usersTable, usageLogsTable, verificationSessionsTable, apiKeysTable, smsDevicesTable, smsProbeResultsTable } from "@workspace/db";
import { eq, and, desc, count, sql, inArray, isNull } from "drizzle-orm";
import { requireAdmin } from "../middlewares/requireAdmin";
import { requireAdminIp } from "../middlewares/requireAdminIp";
import { signToken } from "../lib/jwt";
import type { AuthRequest } from "../middlewares/requireJwt";
import { detectCarrierFromEmail, extractPhoneFromEmail } from "./email";

const router = Router();

// All admin routes require admin auth + IP whitelist
router.use(requireAdminIp);
router.use(requireAdmin);

// ---------------------------------------------------------------------------
// GET /admin/users
// ---------------------------------------------------------------------------
router.get("/admin/users", async (_req, res) => {
  const users = await db
    .select({
      id: usersTable.id,
      email: usersTable.email,
      name: usersTable.name,
      company: usersTable.company,
      planId: usersTable.planId,
      isAdmin: usersTable.isAdmin,
      createdAt: usersTable.createdAt,
    })
    .from(usersTable)
    .orderBy(desc(usersTable.createdAt));

  const stats = await db
    .select({ userId: usageLogsTable.userId, total: count() })
    .from(usageLogsTable)
    .groupBy(usageLogsTable.userId);

  const statsMap = new Map(stats.map((s) => [s.userId, Number(s.total)]));

  const keyStats = await db
    .select({ userId: apiKeysTable.userId, keyCount: count() })
    .from(apiKeysTable)
    .where(eq(apiKeysTable.isActive, true))
    .groupBy(apiKeysTable.userId);

  const keyMap = new Map(keyStats.map((k) => [k.userId, Number(k.keyCount)]));

  res.json(
    users.map((u) => ({
      ...u,
      createdAt: u.createdAt.toISOString(),
      totalRequests: statsMap.get(u.id) ?? 0,
      activeKeyCount: keyMap.get(u.id) ?? 0,
    })),
  );
});

// ---------------------------------------------------------------------------
// GET /admin/stats
// ---------------------------------------------------------------------------
router.get("/admin/stats", async (_req, res) => {
  const [userCount] = await db.select({ count: count() }).from(usersTable);
  const [sessionCount] = await db.select({ count: count() }).from(verificationSessionsTable);
  const [usageCount] = await db.select({ count: count() }).from(usageLogsTable);

  const byMethod = await db
    .select({ method: verificationSessionsTable.method, total: count() })
    .from(verificationSessionsTable)
    .groupBy(verificationSessionsTable.method);

  const byStatus = await db
    .select({ status: verificationSessionsTable.status, total: count() })
    .from(verificationSessionsTable)
    .groupBy(verificationSessionsTable.status);

  const todayStart = new Date();
  todayStart.setHours(0, 0, 0, 0);

  const [todayCount] = await db
    .select({ count: count() })
    .from(verificationSessionsTable)
    .where(sql`${verificationSessionsTable.createdAt} >= ${todayStart}`);

  res.json({
    totalUsers: Number(userCount?.count ?? 0),
    totalSessions: Number(sessionCount?.count ?? 0),
    totalUsageLogs: Number(usageCount?.count ?? 0),
    todaySessions: Number(todayCount?.count ?? 0),
    byMethod: Object.fromEntries(byMethod.map((m) => [m.method, Number(m.total)])),
    byStatus: Object.fromEntries(byStatus.map((s) => [s.status, Number(s.total)])),
  });
});

// ---------------------------------------------------------------------------
// GET /admin/sessions
// ---------------------------------------------------------------------------
router.get("/admin/sessions", async (req, res) => {
  const limit = Math.min(Number(req.query["limit"] ?? 50), 200);

  const sessions = await db
    .select({
      id: verificationSessionsTable.id,
      userId: verificationSessionsTable.userId,
      method: verificationSessionsTable.method,
      status: verificationSessionsTable.status,
      phone: verificationSessionsTable.phone,
      createdAt: verificationSessionsTable.createdAt,
      expiresAt: verificationSessionsTable.expiresAt,
      verifiedAt: verificationSessionsTable.verifiedAt,
    })
    .from(verificationSessionsTable)
    .orderBy(desc(verificationSessionsTable.createdAt))
    .limit(limit);

  const userIds = [...new Set(sessions.map((s) => s.userId))];
  const users =
    userIds.length > 0
      ? await db
          .select({ id: usersTable.id, email: usersTable.email, name: usersTable.name })
          .from(usersTable)
          .where(inArray(usersTable.id, userIds))
      : [];
  const userMap = new Map(users.map((u) => [u.id, u]));

  res.json(
    sessions.map((s) => ({
      ...s,
      createdAt: s.createdAt.toISOString(),
      expiresAt: s.expiresAt.toISOString(),
      verifiedAt: s.verifiedAt?.toISOString() ?? null,
      phone: s.phone ? `****${s.phone.slice(-4)}` : null,
      userEmail: userMap.get(s.userId)?.email ?? null,
      userName: userMap.get(s.userId)?.name ?? null,
    })),
  );
});

// ---------------------------------------------------------------------------
// PATCH /admin/users/:id/plan
// ---------------------------------------------------------------------------
router.patch("/admin/users/:id/plan", async (req: AuthRequest, res) => {
  const userId = String(req.params["id"] ?? "");
  const { planId } = req.body as { planId: string };
  if (!planId) { res.status(400).json({ error: "planId required" }); return; }

  const [updated] = await db
    .update(usersTable)
    .set({ planId })
    .where(eq(usersTable.id, userId))
    .returning({ id: usersTable.id, planId: usersTable.planId });

  if (!updated) { res.status(404).json({ error: "User not found" }); return; }
  res.json(updated);
});

// ---------------------------------------------------------------------------
// PATCH /admin/users/:id/admin
// ---------------------------------------------------------------------------
router.patch("/admin/users/:id/admin", async (req: AuthRequest, res) => {
  const userId = String(req.params["id"] ?? "");
  const { isAdmin } = req.body as { isAdmin: boolean };

  const [updated] = await db
    .update(usersTable)
    .set({ isAdmin: Boolean(isAdmin) })
    .where(eq(usersTable.id, userId))
    .returning({ id: usersTable.id, isAdmin: usersTable.isAdmin });

  if (!updated) { res.status(404).json({ error: "User not found" }); return; }
  res.json(updated);
});

// ---------------------------------------------------------------------------
// POST /admin/impersonate/:userId
// 관리자가 특정 유저로 위장로그인할 수 있는 단기 토큰(2h) 발급
// ---------------------------------------------------------------------------
router.post("/admin/impersonate/:userId", async (req: AuthRequest, res) => {
  const targetId = String(req.params["userId"] ?? "");

  const [target] = await db
    .select({ id: usersTable.id, email: usersTable.email, name: usersTable.name, isAdmin: usersTable.isAdmin, tokenVersion: usersTable.tokenVersion })
    .from(usersTable)
    .where(eq(usersTable.id, targetId))
    .limit(1);

  if (!target) {
    res.status(404).json({ error: "User not found" });
    return;
  }

  // Security: never allow impersonating another admin account. Impersonation is
  // meant for support/QA acting as a normal end user. Minting an admin-shaped
  // token here would let a (possibly compromised) admin move laterally to higher-
  // privilege accounts and obscure attribution in the audit trail.
  if (target.isAdmin) {
    res.status(403).json({ error: "Impersonating another admin account is not permitted." });
    return;
  }

  // Issue a short-lived token (2 hours) carrying the target user's identity
  // We embed an impersonatedBy field so the main app can show a banner
  const token = signToken(
    {
      userId: target.id,
      email: target.email,
      impersonatedBy: req.userEmail,
      tokenVersion: target.tokenVersion ?? 0,
    },
    "2h",
  );

  res.json({
    token,
    user: {
      id: target.id,
      email: target.email,
      name: target.name,
    },
    expiresIn: "2h",
  });
});

// ---------------------------------------------------------------------------
// SMS 수신 기기(자격증명) 관리
//
// 전역 SMS_WEBHOOK_SECRET을 APK에 굽던 모델을 대체한다. 운영자가 기기를 만들면
// 서버가 고유 secret을 1회 반환하고, 그 값을 해당 기기 앱에 입력한다. secret은
// 생성 시점에만 노출되고 목록 조회에서는 절대 반환하지 않는다.
// ---------------------------------------------------------------------------

// 기기가 마지막으로 전달에 성공한 뒤 이 시간(분)을 넘기면 "응답 없음(stale)"으로 본다.
// 실제 SMS는 산발적으로 오므로 임계값은 넉넉하게 두고, 환경변수로 조정할 수 있게 한다.
const SMS_DEVICE_STALE_MINUTES = Math.max(
  1,
  Number(process.env["SMS_DEVICE_STALE_MINUTES"] ?? 60),
);

// GET /admin/sms-devices — 기기 목록 (secret 미포함)
router.get("/admin/sms-devices", async (_req, res) => {
  const devices = await db
    .select({
      id: smsDevicesTable.id,
      label: smsDevicesTable.label,
      createdAt: smsDevicesTable.createdAt,
      revokedAt: smsDevicesTable.revokedAt,
      lastUsedAt: smsDevicesTable.lastUsedAt,
      lastSeenAt: smsDevicesTable.lastSeenAt,
    })
    .from(smsDevicesTable)
    .orderBy(desc(smsDevicesTable.createdAt));

  const now = new Date();
  const thresholdMs = SMS_DEVICE_STALE_MINUTES * 60_000;

  res.json(
    devices.map((d) => {
      const revoked = d.revokedAt !== null;

      const minutesSinceLastUse =
        d.lastUsedAt != null
          ? Math.floor((now.getTime() - d.lastUsedAt.getTime()) / 60_000)
          : null;

      const minutesSinceLastSeen =
        d.lastSeenAt != null
          ? Math.floor((now.getTime() - d.lastSeenAt.getTime()) / 60_000)
          : null;

      // 하트비트가 있는 기기 → lastSeenAt 기준으로 생존 여부 판단.
      // 하트비트 미지원 구버전 → lastUsedAt으로 폴백 (업그레이드 전 오탐 방지).
      const heartbeatAvailable = d.lastSeenAt != null;
      const stale = !revoked && (
        heartbeatAvailable
          ? now.getTime() - d.lastSeenAt!.getTime() > thresholdMs
          : d.lastUsedAt != null && now.getTime() - d.lastUsedAt.getTime() > thresholdMs
      );

      return {
        ...d,
        revoked,
        stale,
        heartbeatAvailable,
        minutesSinceLastUse,
        minutesSinceLastSeen,
        staleThresholdMinutes: SMS_DEVICE_STALE_MINUTES,
      };
    }),
  );
});

// POST /admin/sms-devices — 기기 등록 + secret 발급 (secret은 이때만 반환)
router.post("/admin/sms-devices", async (req: AuthRequest, res) => {
  const label = String((req.body?.label ?? "")).trim();
  if (!label || label.length > 100) {
    res.status(400).json({ error: "label is required (1-100 chars)" });
    return;
  }

  const secret = crypto.randomBytes(32).toString("hex");
  const [device] = await db
    .insert(smsDevicesTable)
    .values({ label, secret })
    .returning({
      id: smsDevicesTable.id,
      label: smsDevicesTable.label,
      createdAt: smsDevicesTable.createdAt,
    });

  // secret은 생성 응답에서 단 1회만 노출된다.
  res.status(201).json({ ...device, secret });
});

// POST /admin/sms-devices/:id/revoke — 기기 자격증명 폐기 (이후 웹훅 거부됨)
router.post("/admin/sms-devices/:id/revoke", async (req, res) => {
  const id = String(req.params["id"] ?? "");
  if (!/^[0-9a-f-]{36}$/i.test(id)) {
    res.status(400).json({ error: "Invalid device id" });
    return;
  }

  const result = await db
    .update(smsDevicesTable)
    .set({ revokedAt: new Date() })
    .where(and(eq(smsDevicesTable.id, id), isNull(smsDevicesTable.revokedAt)))
    .returning({ id: smsDevicesTable.id });

  if (result.length === 0) {
    res.status(404).json({ error: "Device not found or already revoked" });
    return;
  }
  res.json({ id, revoked: true });
});

// ---------------------------------------------------------------------------
// GET /admin/sms-probe — 운영 SMS 전달 헬스체크(프로브) 최근 상태
//
// 스케줄러가 주기적으로 기록한 sms_probe_results 의 가장 최근 행을 반환한다.
// configured=false 면 PROD_DEVICE_ID/SECRET 미설정으로 프로브가 비활성 상태다.
// ---------------------------------------------------------------------------
router.get("/admin/sms-probe", async (_req, res) => {
  const configured = Boolean(
    process.env["PROD_DEVICE_ID"] && process.env["PROD_DEVICE_SECRET"],
  );
  const alertEmailConfigured = Boolean((process.env["ALERT_EMAIL"] ?? "").trim());

  const [latest] = await db
    .select({
      ok: smsProbeResultsTable.ok,
      detail: smsProbeResultsTable.detail,
      latencyMs: smsProbeResultsTable.latencyMs,
      checkedAt: smsProbeResultsTable.checkedAt,
    })
    .from(smsProbeResultsTable)
    .orderBy(desc(smsProbeResultsTable.checkedAt))
    .limit(1);

  res.json({
    configured,
    alertEmailConfigured,
    latest: latest
      ? {
          ok: latest.ok,
          detail: latest.detail,
          latencyMs: latest.latencyMs,
          checkedAt: latest.checkedAt.toISOString(),
        }
      : null,
  });
});

// ---------------------------------------------------------------------------
// GET /admin/sms-probe/history?limit=50 — 최근 프로브 점검 이력(타임라인)
//
// sms_probe_results 의 최근 N개 행을 시간 역순으로 반환한다. 운영자가 장애가
// 언제 시작됐는지, 얼마나 지속됐는지, 실패가 깜빡이는지(flapping)를 한눈에 볼 수
// 있게 한다. 행은 스케줄러가 7일치만 유지한다.
// ---------------------------------------------------------------------------
router.get("/admin/sms-probe/history", async (req, res) => {
  const limit = Math.min(Math.max(Number(req.query["limit"] ?? 50), 1), 200);

  const rows = await db
    .select({
      id: smsProbeResultsTable.id,
      ok: smsProbeResultsTable.ok,
      detail: smsProbeResultsTable.detail,
      latencyMs: smsProbeResultsTable.latencyMs,
      checkedAt: smsProbeResultsTable.checkedAt,
    })
    .from(smsProbeResultsTable)
    .orderBy(desc(smsProbeResultsTable.checkedAt))
    .limit(limit);

  res.json(
    rows.map((r) => ({
      id: r.id,
      ok: r.ok,
      detail: r.detail,
      latencyMs: r.latencyMs,
      checkedAt: r.checkedAt.toISOString(),
    })),
  );
});

// ---------------------------------------------------------------------------
// POST /admin/email/force-verify
//
// Resend 웹훅이 미설정이거나 서명 오류로 자동 처리가 안 된 경우,
// 어드민이 이메일 메타데이터를 직접 입력해 인증을 수동으로 완료시킨다.
//
// Body: { from, to, subject?, text?, bodyCode? }
//   from     — 통신사 발신 주소 (예: 01090557017@mmsmail.uplus.co.kr)
//   to       — 수신 주소      (예: 01090557017@verime.kr)
//   subject  — 이메일 제목 (선택, SMS→MMS 변환 시 여기에 코드가 들어옴)
//   text     — 이메일 본문 (선택)
//   bodyCode — 인증 코드를 직접 지정 (선택, subject/text 파싱 실패 시 우선 사용)
// ---------------------------------------------------------------------------
router.post("/admin/email/force-verify", async (req, res) => {
  const { from, to, subject, text, bodyCode: explicitCode } = req.body ?? {};

  if (!from || !to) {
    res.status(400).json({ error: "from, to 필드가 필요합니다" });
    return;
  }

  const fromClean = String(from).trim().toLowerCase().replace(/^.*<(.+)>$/, "$1");
  const toClean   = String(to).trim().toLowerCase().replace(/^.*<(.+)>$/, "$1");

  const fromCarrier = detectCarrierFromEmail(fromClean);
  if (!fromCarrier) {
    res.status(422).json({
      ok: false,
      reason: "sender_not_carrier",
      message: `발신 도메인이 통신사 화이트리스트에 없습니다: ${fromClean.split("@")[1]}`,
    });
    return;
  }

  const toPhone = extractPhoneFromEmail(toClean);
  if (!toPhone) {
    res.status(422).json({ ok: false, reason: "invalid_to_address", message: "수신 주소에서 전화번호를 추출할 수 없습니다" });
    return;
  }

  // 코드 추출: 명시적 > subject > text 순
  const CODE_RE = /\b([0-9]{4})\b/;
  let bodyCode: string | null = explicitCode ? String(explicitCode).trim() : null;
  if (!bodyCode && subject) { const m = String(subject).match(CODE_RE); if (m) bodyCode = m[1]!; }
  if (!bodyCode && text)    { const m = String(text).match(CODE_RE);    if (m) bodyCode = m[1]!; }

  if (!bodyCode) {
    res.status(422).json({ ok: false, reason: "no_body_code", message: "코드를 찾을 수 없습니다. bodyCode, subject, text 중 하나에 4자리 숫자를 포함해 주세요." });
    return;
  }

  // 세션 조회 및 업데이트
  const CARRIER_CANONICAL: Record<string, string> = { skt: "skt", kt: "kt", lgu: "lgu" };
  const now = new Date();

  const sessions = await db
    .select()
    .from(verificationSessionsTable)
    .where(
      and(
        eq(verificationSessionsTable.method, "email"),
        eq(verificationSessionsTable.status, "pending"),
        eq(verificationSessionsTable.phone, toPhone),
        sql`${verificationSessionsTable.expiresAt} > ${now}`,
      ),
    )
    .orderBy(sql`${verificationSessionsTable.createdAt} DESC`)
    .limit(20);

  const matched = sessions.find((s) => {
    try {
      const meta = s.metadata ? JSON.parse(s.metadata) : {};
      const codeMatch    = meta.code === bodyCode!.toUpperCase().trim();
      const carrierMatch = !meta.carrier || CARRIER_CANONICAL[meta.carrier] === fromCarrier;
      return codeMatch && carrierMatch;
    } catch { return false; }
  });

  if (!matched) {
    const hint = sessions.length > 0
      ? `세션은 ${sessions.length}건 있으나 코드(${bodyCode}) 또는 통신사(${fromCarrier}) 불일치`
      : `phone=${toPhone} 에 해당하는 pending 세션 없음`;
    res.status(422).json({ ok: false, reason: "no_session_match", message: hint });
    return;
  }

  const updated = await db
    .update(verificationSessionsTable)
    .set({
      status:     "verified",
      verifiedAt: now,
      metadata:   JSON.stringify({ carrier: fromCarrier, verifiedFrom: fromClean, verifiedTo: toClean, forcedByAdmin: true }),
    })
    .where(
      and(
        eq(verificationSessionsTable.id, matched.id),
        eq(verificationSessionsTable.status, "pending"),
      ),
    );

  if (!updated.rowCount || updated.rowCount === 0) {
    res.json({ ok: false, reason: "already_verified" });
    return;
  }

  res.json({
    ok: true,
    sessionId: matched.id,
    phone: toPhone,
    carrier: fromCarrier,
    code: bodyCode,
    message: `세션 ${matched.id.slice(0, 8)}… 수동 인증 완료`,
  });
});

// ---------------------------------------------------------------------------
// GET /admin/server-info  — 운영 서버 공인 IP 조회
// ---------------------------------------------------------------------------
router.get("/admin/server-info", async (_req, res) => {
  try {
    const { getServerIp } = await import("../lib/proxy-alert");
    const ip = await getServerIp();
    res.json({ ip: ip ?? null });
  } catch {
    res.json({ ip: null });
  }
});

// ---------------------------------------------------------------------------
// POST /admin/secrets/export
//
// process.env 에서 프로젝트 시크릿만 추려 AES-256-GCM + PBKDF2 로 암호화한
// .enc 파일을 반환한다. 복호화는 브라우저 Web Crypto API 로 완전 클라이언트
// 사이드에서 처리하므로 복호화된 값이 서버로 다시 전달되지 않는다.
//
// 바이너리 포맷: [4B version=1][16B salt][12B iv][ciphertext||16B authTag]
// ---------------------------------------------------------------------------

const EXCLUDED_PREFIXES = [
  "REPL_", "NODE_", "npm_", "PNPM_",
  "LC_", "XDG_",
];

const EXCLUDED_EXACT = new Set([
  "DATABASE_URL",
  "PATH", "HOME", "PWD", "TERM", "USER", "SHELL",
  "LANG", "HOSTNAME", "LOGNAME", "TMPDIR",
  "PORT", "HOST",
  "SSH_AUTH_SOCK", "SSH_TTY",
  "OLDPWD", "SHLVL", "_",
]);

function collectProjectSecrets(): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [key, val] of Object.entries(process.env)) {
    if (val === undefined) continue;
    if (EXCLUDED_EXACT.has(key)) continue;
    if (EXCLUDED_PREFIXES.some((p) => key.startsWith(p))) continue;
    out[key] = val;
  }
  return out;
}

router.post("/admin/secrets/export", async (req, res) => {
  const { password } = req.body as { password?: string };

  if (!password || password.length < 8) {
    res.status(400).json({ error: "비밀번호는 8자 이상이어야 합니다" });
    return;
  }

  const secrets = collectProjectSecrets();
  const plaintext = Buffer.from(JSON.stringify(secrets), "utf8");

  const salt = crypto.randomBytes(16);
  const iv   = crypto.randomBytes(12);

  const key = await new Promise<Buffer>((resolve, reject) => {
    crypto.pbkdf2(password, salt, 120_000, 32, "sha256", (err, derived) => {
      if (err) reject(err); else resolve(derived);
    });
  });

  const cipher = crypto.createCipheriv("aes-256-gcm", key, iv);
  const ct1 = cipher.update(plaintext);
  const ct2 = cipher.final();
  const tag  = cipher.getAuthTag(); // 16 bytes

  const version = Buffer.alloc(4);
  version.writeUInt32BE(1, 0);

  const payload = Buffer.concat([version, salt, iv, ct1, ct2, tag]);

  const date = new Date().toISOString().slice(0, 10).replace(/-/g, "");

  // Note: intentionally do NOT emit an X-Exported-Keys header. Listing every
  // exported secret's name (JWT_SECRET, DATABASE_URL, captcha keys, ...) in a
  // plainly-readable header that crosses browser origins is itself sensitive
  // data disclosure — it tells an observer exactly which secrets exist.
  res
    .status(200)
    .setHeader("Content-Type", "application/octet-stream")
    .setHeader("Content-Disposition", `attachment; filename=verifyme-secrets-${date}.enc`)
    .send(payload);
});

export default router;
