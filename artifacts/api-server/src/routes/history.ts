import { Router } from "express";
import { db, verificationSessionsTable } from "@workspace/db";
import { eq, desc, and, gte, lte, count } from "drizzle-orm";
import { requireJwt, type AuthRequest } from "../middlewares/requireJwt";

const router = Router();

router.get("/v1/history", requireJwt, async (req: AuthRequest, res) => {
  const { method, status, dateFrom, dateTo, limit: limitRaw, offset: offsetRaw } = req.query as {
    method?: string;
    status?: string;
    dateFrom?: string;
    dateTo?: string;
    limit?: string;
    offset?: string;
  };

  const limit = Math.min(Math.max(parseInt(limitRaw ?? "50", 10) || 50, 1), 200);
  const offset = Math.max(parseInt(offsetRaw ?? "0", 10) || 0, 0);

  const conditions = [eq(verificationSessionsTable.userId, req.userId!)];

  if (method && ["sms", "email", "carrier"].includes(method)) {
    conditions.push(
      eq(
        verificationSessionsTable.method,
        method as "sms" | "email" | "carrier"
      )
    );
  }

  if (
    status &&
    ["pending", "awaiting_otp", "verified", "failed", "expired"].includes(
      status
    )
  ) {
    conditions.push(
      eq(
        verificationSessionsTable.status,
        status as
          | "pending"
          | "awaiting_otp"
          | "verified"
          | "failed"
          | "expired"
      )
    );
  }

  if (dateFrom) {
    const from = new Date(dateFrom);
    if (!isNaN(from.getTime())) {
      conditions.push(gte(verificationSessionsTable.createdAt, from));
    }
  }

  if (dateTo) {
    const to = new Date(dateTo);
    if (!isNaN(to.getTime())) {
      conditions.push(lte(verificationSessionsTable.createdAt, to));
    }
  }

  const where = and(...conditions);

  const [totalResult, statusRows, rows] = await Promise.all([
    db
      .select({ total: count() })
      .from(verificationSessionsTable)
      .where(where),
    db
      .select({ status: verificationSessionsTable.status, cnt: count() })
      .from(verificationSessionsTable)
      .where(where)
      .groupBy(verificationSessionsTable.status),
    db
      .select({
        id: verificationSessionsTable.id,
        method: verificationSessionsTable.method,
        status: verificationSessionsTable.status,
        phone: verificationSessionsTable.phone,
        metadata: verificationSessionsTable.metadata,
        createdAt: verificationSessionsTable.createdAt,
        verifiedAt: verificationSessionsTable.verifiedAt,
      })
      .from(verificationSessionsTable)
      .where(where)
      .orderBy(desc(verificationSessionsTable.createdAt))
      .limit(limit)
      .offset(offset),
  ]);

  const total = totalResult[0]?.total ?? 0;

  const statusCounts = {
    verified: 0,
    failed: 0,
    expired: 0,
    pending: 0,
    awaiting_otp: 0,
  };
  for (const row of statusRows) {
    const s = row.status as keyof typeof statusCounts;
    if (s in statusCounts) {
      statusCounts[s] = row.cnt;
    }
  }

  const items = rows.map((row) => {
    let carrier: string | null = null;
    if (row.metadata) {
      try {
        const meta = JSON.parse(row.metadata);
        carrier = meta.carrier ?? null;
      } catch {
        // ignore parse errors
      }
    }
    const phone = row.phone;
    const maskedPhone = phone.length >= 4 ? `****${phone.slice(-4)}` : "****";

    return {
      id: row.id,
      createdAt: row.createdAt.toISOString(),
      method: row.method,
      phone: maskedPhone,
      carrier,
      status: row.status,
      verifiedAt: row.verifiedAt ? row.verifiedAt.toISOString() : null,
    };
  });

  return res.status(200).json({ items, total, limit, offset, statusCounts });
});

export default router;
