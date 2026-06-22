import { Router } from "express";
import { db, usageLogsTable, usersTable } from "@workspace/db";
import { eq, and, sql, count } from "drizzle-orm";
import { requireJwt, type AuthRequest } from "../middlewares/requireJwt";

const router = Router();

const BILLING_PLANS_STATIC = [
  {
    id: "starter",
    name: "Starter",
    monthlyFeeUsd: 10,
    includedRequests: 220,
    overageRateKrw: 60,
    description: "소규모 서비스에 적합한 시작 플랜",
  },
  {
    id: "growth",
    name: "Growth",
    monthlyFeeUsd: 20,
    includedRequests: 450,
    overageRateKrw: 55,
    description: "성장하는 서비스를 위한 플랜",
  },
  {
    id: "scale",
    name: "Scale",
    monthlyFeeUsd: 30,
    includedRequests: 700,
    overageRateKrw: 50,
    description: "대규모 트래픽을 처리하는 엔터프라이즈 플랜",
  },
];

const PLAN_MAP: Record<string, { includedRequests: number; overageRateKrw: number }> = {
  starter: { includedRequests: 220, overageRateKrw: 60 },
  growth: { includedRequests: 450, overageRateKrw: 55 },
  scale: { includedRequests: 700, overageRateKrw: 50 },
};

router.get("/usage", requireJwt, async (req: AuthRequest, res) => {
  const [user] = await db
    .select({ planId: usersTable.planId })
    .from(usersTable)
    .where(eq(usersTable.id, req.userId!));

  if (!user) return res.status(404).json({ error: "User not found" });

  const now = new Date();
  const period = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}`;
  const periodStart = new Date(now.getFullYear(), now.getMonth(), 1);

  const rows = await db
    .select({
      method: usageLogsTable.method,
      status: usageLogsTable.status,
      cnt: count(usageLogsTable.id),
    })
    .from(usageLogsTable)
    .where(
      and(
        eq(usageLogsTable.userId, req.userId!),
        sql`${usageLogsTable.createdAt} >= ${periodStart}`,
      ),
    )
    .groupBy(usageLogsTable.method, usageLogsTable.status);

  const successByMethod: Record<string, number> = { carrier: 0, sms: 0, email: 0 };
  const failedByMethod: Record<string, number> = { carrier: 0, sms: 0, email: 0 };

  for (const row of rows) {
    if (row.status === "success") {
      successByMethod[row.method] = (successByMethod[row.method] ?? 0) + Number(row.cnt);
    } else {
      failedByMethod[row.method] = (failedByMethod[row.method] ?? 0) + Number(row.cnt);
    }
  }

  const plan = PLAN_MAP[user.planId] ?? PLAN_MAP["starter"];

  // Billing: only carrier verifications count against the included quota.
  // SMS and email verifications are always free (unlimited).
  const carrierSuccessCount = successByMethod.carrier;
  const overageRequests = Math.max(0, carrierSuccessCount - plan.includedRequests);
  const overageCostKrw = overageRequests * plan.overageRateKrw;

  return res.status(200).json({
    period,
    planId: user.planId,
    // Total successful verifications across all methods (for display)
    totalRequests: successByMethod.carrier + successByMethod.sms + successByMethod.email,
    // Carrier quota tracking
    carrierVerifications: successByMethod.carrier,
    includedRequests: plan.includedRequests,
    overageRequests,
    overageCostKrw,
    // Free method counts
    smsVerifications: successByMethod.sms,
    emailVerifications: successByMethod.email,
  });
});

router.get("/usage/history", requireJwt, async (req: AuthRequest, res) => {
  const thirtyDaysAgo = new Date();
  thirtyDaysAgo.setDate(thirtyDaysAgo.getDate() - 30);

  const rows = await db
    .select({
      date: sql<string>`date(${usageLogsTable.createdAt})`,
      method: usageLogsTable.method,
      cnt: count(usageLogsTable.id),
    })
    .from(usageLogsTable)
    .where(
      and(
        eq(usageLogsTable.userId, req.userId!),
        eq(usageLogsTable.status, "success"),
        sql`${usageLogsTable.createdAt} >= ${thirtyDaysAgo}`,
      ),
    )
    .groupBy(sql`date(${usageLogsTable.createdAt})`, usageLogsTable.method)
    .orderBy(sql`date(${usageLogsTable.createdAt})`);

  return res.status(200).json(
    rows.map((r) => ({ date: r.date, method: r.method, count: Number(r.cnt) })),
  );
});

router.get("/plans", (_req, res) => {
  return res.status(200).json(BILLING_PLANS_STATIC);
});

export default router;
