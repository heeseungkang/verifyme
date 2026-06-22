import { Request, Response, NextFunction } from "express";
import { createHash } from "crypto";
import { db, apiKeysTable, usersTable, usageLogsTable } from "@workspace/db";
import { eq, and, sql } from "drizzle-orm";

export interface ApiKeyRequest extends Request {
  apiKeyId?: string;
  apiUserId?: string;
  apiUserPlan?: string;
}

const BILLING_PLANS: Record<string, { includedRequests: number; overageRateKrw: number }> = {
  starter: { includedRequests: 220, overageRateKrw: 60 },
  growth: { includedRequests: 450, overageRateKrw: 55 },
  scale: { includedRequests: 700, overageRateKrw: 50 },
};

export function requireApiKey(req: ApiKeyRequest, res: Response, next: NextFunction): void {
  void (async () => {
    const rawKey = req.headers["x-api-key"] as string | undefined;
    if (!rawKey) {
      res.status(401).json({ error: "X-API-Key header required" });
      return;
    }

    const keyHash = createHash("sha256").update(rawKey).digest("hex");

    const [keyRow] = await db
      .select({
        id: apiKeysTable.id,
        userId: apiKeysTable.userId,
        isActive: apiKeysTable.isActive,
        planId: usersTable.planId,
      })
      .from(apiKeysTable)
      .innerJoin(usersTable, eq(apiKeysTable.userId, usersTable.id))
      .where(and(eq(apiKeysTable.keyHash, keyHash), eq(apiKeysTable.isActive, true)));

    if (!keyRow) {
      res.status(401).json({ error: "Invalid or inactive API key" });
      return;
    }

    const now = new Date();
    const periodStart = new Date(now.getFullYear(), now.getMonth(), 1);

    const [usageRow] = await db
      .select({ count: sql<number>`count(*)::int` })
      .from(usageLogsTable)
      .where(
        and(
          eq(usageLogsTable.userId, keyRow.userId),
          sql`${usageLogsTable.createdAt} >= ${periodStart}`,
        ),
      );

    const used = usageRow?.count ?? 0;
    const plan = BILLING_PLANS[keyRow.planId] ?? BILLING_PLANS["starter"];

    if (used >= plan.includedRequests * 2) {
      res.status(402).json({ error: "Usage limit exceeded. Please upgrade your plan." });
      return;
    }

    await db
      .update(apiKeysTable)
      .set({ lastUsedAt: now })
      .where(eq(apiKeysTable.id, keyRow.id));

    req.apiKeyId = keyRow.id;
    req.apiUserId = keyRow.userId;
    req.apiUserPlan = keyRow.planId;
    next();
  })();
}
