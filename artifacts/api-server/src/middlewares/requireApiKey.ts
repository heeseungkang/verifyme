import { Request, Response, NextFunction } from "express";
import { createHash } from "crypto";
import { db, apiKeysTable, usersTable, usageLogsTable } from "@workspace/db";
import { eq, and, sql, count } from "drizzle-orm";

export interface ApiKeyRequest extends Request {
  apiKeyId?: string;
  apiUserId?: string;
  apiUserPlan?: string;
  verificationMethod?: string;
}

const BILLING_PLANS: Record<string, { includedRequests: number; overageRateKrw: number }> = {
  starter: { includedRequests: 220, overageRateKrw: 60 },
  growth:  { includedRequests: 450, overageRateKrw: 55 },
  scale:   { includedRequests: 700, overageRateKrw: 50 },
};

export function requireApiKey(
  method: "carrier" | "sms" | "email" = "carrier",
): (req: ApiKeyRequest, res: Response, next: NextFunction) => void {
  return (req, res, next) => {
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
        .select({ cnt: count(usageLogsTable.id) })
        .from(usageLogsTable)
        .where(
          and(
            eq(usageLogsTable.userId, keyRow.userId),
            sql`${usageLogsTable.createdAt} >= ${periodStart}`,
          ),
        );

      const used = Number(usageRow?.cnt ?? 0);
      const plan = BILLING_PLANS[keyRow.planId] ?? BILLING_PLANS["starter"];

      if (method === "carrier" && used >= plan.includedRequests * 10) {
        res.status(429).json({
          error: "Monthly request limit exceeded. Please contact support.",
          used,
          limit: plan.includedRequests * 10,
        });
        return;
      }

      await db
        .update(apiKeysTable)
        .set({ lastUsedAt: now })
        .where(eq(apiKeysTable.id, keyRow.id));

      req.apiKeyId = keyRow.id;
      req.apiUserId = keyRow.userId;
      req.apiUserPlan = keyRow.planId;
      req.verificationMethod = method;
      next();
    })();
  };
}

export async function logUsage(
  userId: string,
  apiKeyId: string,
  method: "carrier" | "sms" | "email",
  status: "success" | "failed",
  meta?: Record<string, unknown>,
): Promise<void> {
  await db.insert(usageLogsTable).values({
    userId,
    apiKeyId,
    method,
    status,
  });
}
