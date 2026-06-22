import { Router } from "express";
import crypto, { createHash } from "crypto";
import { db, apiKeysTable } from "@workspace/db";
import { eq, and } from "drizzle-orm";
import { requireJwt, type AuthRequest } from "../middlewares/requireJwt";
import { CreateApiKeyBody } from "@workspace/api-zod";

const router = Router();

function keyToDto(key: typeof apiKeysTable.$inferSelect) {
  return {
    id: key.id,
    name: key.name,
    prefix: key.prefix,
    isActive: key.isActive,
    lastUsedAt: key.lastUsedAt?.toISOString() ?? null,
    createdAt: key.createdAt.toISOString(),
  };
}

router.get("/keys", requireJwt, async (req: AuthRequest, res) => {
  const keys = await db
    .select()
    .from(apiKeysTable)
    .where(and(eq(apiKeysTable.userId, req.userId!), eq(apiKeysTable.isActive, true)));

  return res.status(200).json(keys.map(keyToDto));
});

router.post("/keys", requireJwt, async (req: AuthRequest, res) => {
  const parsed = CreateApiKeyBody.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: "Invalid request body" });
  }
  const { name } = parsed.data;

  const rawKey = `vm_live_${crypto.randomBytes(24).toString("hex")}`;
  const keyHash = createHash("sha256").update(rawKey).digest("hex");
  const prefix = rawKey.substring(0, 16);

  const [key] = await db
    .insert(apiKeysTable)
    .values({
      userId: req.userId!,
      name,
      keyHash,
      prefix,
      isActive: true,
    })
    .returning();

  return res.status(201).json({
    ...keyToDto(key),
    key: rawKey,
  });
});

router.delete("/keys/:keyId", requireJwt, async (req: AuthRequest, res) => {
  const keyId = String(req.params.keyId);

  const [key] = await db
    .select({ id: apiKeysTable.id, userId: apiKeysTable.userId })
    .from(apiKeysTable)
    .where(and(eq(apiKeysTable.id, keyId), eq(apiKeysTable.userId, req.userId!)));

  if (!key) {
    return res.status(404).json({ error: "API key not found" });
  }

  await db
    .update(apiKeysTable)
    .set({ isActive: false })
    .where(eq(apiKeysTable.id, keyId));

  return res.status(200).json({ success: true, message: "API key revoked" });
});

export default router;
