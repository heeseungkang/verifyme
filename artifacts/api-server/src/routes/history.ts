import { Router } from "express";
import { db, verificationSessionsTable } from "@workspace/db";
import { eq, desc, and, gte, lte } from "drizzle-orm";
import { requireJwt, type AuthRequest } from "../middlewares/requireJwt";

const router = Router();

router.get("/v1/history", requireJwt, async (req: AuthRequest, res) => {
  const { method, status, dateFrom, dateTo } = req.query as {
    method?: string;
    status?: string;
    dateFrom?: string;
    dateTo?: string;
  };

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

  const rows = await db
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
    .where(and(...conditions))
    .orderBy(desc(verificationSessionsTable.createdAt))
    .limit(50);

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

  return res.status(200).json(items);
});

export default router;
