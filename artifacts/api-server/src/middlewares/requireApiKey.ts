import { Request, Response, NextFunction } from "express";
import { createHash } from "crypto";
import { db, apiKeysTable, usersTable, usageLogsTable } from "@workspace/db";
import { eq, and, sql, count } from "drizzle-orm";
import { verifyToken } from "../lib/jwt";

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

/**
 * API key authentication middleware.
 *
 * Accepts:
 *   1. X-API-Key header — standard API key auth with quota enforcement
 *   2. Authorization: Bearer <JWT> — admin-only bypass (no quota check, no apiKeyId)
 *
 * Quota semantics (carrier method only):
 *   - SMS and email verification are always free — no quota check applied.
 *   - For carrier: if the caller has consumed >= plan.includedRequests successful carrier
 *     verifications this month, additional requests are billed at the overage rate.
 *     We do NOT hard-block at the included limit so overage billing can work.
 *     We DO hard-block at 5× the included limit as a safety cap against runaway usage,
 *     returning 429 with clear details. This cap can be raised per-customer by support.
 */
export function requireApiKey(
  method: "carrier" | "sms" | "email" = "carrier",
): (req: ApiKeyRequest, res: Response, next: NextFunction) => void {
  return (req, res, next) => {
    void (async () => {
      const rawKey = req.headers["x-api-key"] as string | undefined;

      // ── Admin JWT bypass ──────────────────────────────────────────────────
      if (!rawKey) {
        const authHeader = req.headers["authorization"] as string | undefined;
        if (!authHeader?.startsWith("Bearer ")) {
          res.status(401).json({ error: "X-API-Key header required" });
          return;
        }

        const token = authHeader.slice(7);
        try {
          const payload = verifyToken(token);

          const [adminUser] = await db
            .select({ id: usersTable.id, isAdmin: usersTable.isAdmin, planId: usersTable.planId })
            .from(usersTable)
            .where(eq(usersTable.id, payload.userId));

          if (!adminUser?.isAdmin) {
            res.status(401).json({ error: "X-API-Key header required" });
            return;
          }

          // Admin bypass — no quota check, apiKeyId remains undefined
          req.apiUserId = adminUser.id;
          req.apiUserPlan = adminUser.planId;
          req.verificationMethod = method;
          next();
          return;
        } catch {
          res.status(401).json({ error: "X-API-Key header required" });
          return;
        }
      }

      // ── Standard API key auth ─────────────────────────────────────────────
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

      if (method === "carrier") {
        const now = new Date();
        const periodStart = new Date(now.getFullYear(), now.getMonth(), 1);
        const plan = BILLING_PLANS[keyRow.planId] ?? BILLING_PLANS["starter"];

        const [usageRow] = await db
          .select({ cnt: count(usageLogsTable.id) })
          .from(usageLogsTable)
          .where(
            and(
              eq(usageLogsTable.userId, keyRow.userId),
              eq(usageLogsTable.method, "carrier"),
              eq(usageLogsTable.status, "success"),
              sql`${usageLogsTable.createdAt} >= ${periodStart}`,
            ),
          );

        const used = Number(usageRow?.cnt ?? 0);
        const safetyHardCap = plan.includedRequests * 5;

        if (used >= safetyHardCap) {
          res.status(429).json({
            error: "Monthly carrier verification hard cap reached. Please contact support.",
            used,
            hardCap: safetyHardCap,
            includedRequests: plan.includedRequests,
          });
          return;
        }
      }

      await db
        .update(apiKeysTable)
        .set({ lastUsedAt: new Date() })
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
): Promise<void> {
  await db.insert(usageLogsTable).values({
    userId,
    apiKeyId,
    method,
    status,
  });
}
