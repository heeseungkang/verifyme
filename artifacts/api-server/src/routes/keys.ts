import { Router } from "express";
import { CreateApiKeyBody, RevokeApiKeyParams } from "@workspace/api-zod";
import crypto from "crypto";

const router = Router();

const MOCK_KEYS = [
  {
    id: "key_01",
    name: "Production Key",
    prefix: "vm_live_prod",
    isActive: true,
    lastUsedAt: new Date(Date.now() - 1000 * 60 * 30).toISOString(),
    createdAt: new Date(Date.now() - 1000 * 60 * 60 * 24 * 15).toISOString(),
  },
  {
    id: "key_02",
    name: "Development Key",
    prefix: "vm_live_dev",
    isActive: true,
    lastUsedAt: null,
    createdAt: new Date(Date.now() - 1000 * 60 * 60 * 24 * 5).toISOString(),
  },
];

function requireAuth(req: any, res: any): boolean {
  const auth = req.headers.authorization;
  if (!auth || !auth.startsWith("Bearer ")) {
    res.status(401).json({ error: "Unauthorized" });
    return false;
  }
  return true;
}

router.get("/keys", (req, res) => {
  if (!requireAuth(req, res)) return;
  return res.status(200).json(MOCK_KEYS);
});

router.post("/keys", (req, res) => {
  if (!requireAuth(req, res)) return;
  const parsed = CreateApiKeyBody.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: "Invalid request body" });
  }
  const { name } = parsed.data;
  const rawKey = `vm_live_${crypto.randomBytes(16).toString("hex")}`;
  const newKey = {
    id: `key_${crypto.randomBytes(4).toString("hex")}`,
    name,
    prefix: rawKey.substring(0, 16),
    key: rawKey,
    isActive: true,
    createdAt: new Date().toISOString(),
  };
  return res.status(201).json(newKey);
});

router.delete("/keys/:keyId", (req, res) => {
  if (!requireAuth(req, res)) return;
  const parsed = RevokeApiKeyParams.safeParse(req.params);
  if (!parsed.success) {
    return res.status(400).json({ error: "Invalid params" });
  }
  return res.status(200).json({ success: true, message: "API key revoked" });
});

export default router;
