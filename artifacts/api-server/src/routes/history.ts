import { Router } from "express";
import { db, verificationSessionsTable } from "@workspace/db";
import { eq, desc } from "drizzle-orm";
import { requireJwt, type AuthRequest } from "../middlewares/requireJwt";

const router = Router();

router.get("/v1/history", requireJwt, async (req: AuthRequest, res) => {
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
    .where(eq(verificationSessionsTable.userId, req.userId!))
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
