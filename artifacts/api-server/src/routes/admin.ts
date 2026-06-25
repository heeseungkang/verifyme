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
import { db, usersTable, usageLogsTable, verificationSessionsTable, apiKeysTable } from "@workspace/db";
import { eq, desc, count, sql, inArray } from "drizzle-orm";
import { requireAdmin } from "../middlewares/requireAdmin";
import { requireAdminIp } from "../middlewares/requireAdminIp";
import { signToken } from "../lib/jwt";
import type { AuthRequest } from "../middlewares/requireJwt";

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
    .select({ id: usersTable.id, email: usersTable.email, name: usersTable.name, isAdmin: usersTable.isAdmin })
    .from(usersTable)
    .where(eq(usersTable.id, targetId))
    .limit(1);

  if (!target) {
    res.status(404).json({ error: "User not found" });
    return;
  }

  // Issue a short-lived token (2 hours) carrying the target user's identity
  // We embed an impersonatedBy field so the main app can show a banner
  const token = (await import("jsonwebtoken")).default.sign(
    {
      userId: target.id,
      email: target.email,
      impersonatedBy: req.userEmail,
    },
    process.env["JWT_SECRET"] ?? "verifyme-dev-secret-DO-NOT-USE-IN-PROD",
    { expiresIn: "2h" },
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

export default router;
