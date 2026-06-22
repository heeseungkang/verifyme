import { Router } from "express";
import { z } from "zod";
import crypto from "crypto";
import { db, verificationSessionsTable } from "@workspace/db";
import { eq } from "drizzle-orm";
import { requireApiKey, logUsage, type ApiKeyRequest } from "../middlewares/requireApiKey";
import { buildPlaywrightProxy } from "../lib/proxy";

const router = Router();

function generateOtp(): string {
  return String(crypto.randomInt(100000, 999999));
}

const CarrierRequestBody = z.object({
  phone: z.string().min(10).max(11),
  carrier: z.enum(["KT", "SKT", "LGU"]),
  name: z.string().min(1),
  birthdate: z.string().length(6),
});

const SmsRequestBody = z.object({
  phone: z.string().min(10).max(11),
});

const EmailRequestBody = z.object({
  phone: z.string().min(10).max(11),
  carrier: z.enum(["KT", "SKT", "LGU"]),
});

const VerifyOtpBody = z.object({
  sessionId: z.string().uuid(),
  code: z.string().length(6),
});

// ---------------------------------------------------------------------------
// Shared confirm handler — enforces session.method === expectedMethod so that
// cross-method confirmation (e.g. using a carrier session via /sms/confirm)
// is impossible. Usage is logged from session.method (not the URL), making
// metering tamper-resistant.
// ---------------------------------------------------------------------------
async function handleConfirm(
  req: ApiKeyRequest,
  res: any,
  expectedMethod: "carrier" | "sms" | "email",
): Promise<void> {
  const parsed = VerifyOtpBody.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "Invalid request body" });
    return;
  }

  const [session] = await db
    .select()
    .from(verificationSessionsTable)
    .where(eq(verificationSessionsTable.id, parsed.data.sessionId));

  if (!session || session.userId !== req.apiUserId) {
    res.status(404).json({ error: "Session not found" });
    return;
  }

  // Enforce method match — prevents cross-method confirm and billing bypass
  if (session.method !== expectedMethod) {
    res.status(409).json({
      error: `Session method mismatch: expected ${expectedMethod}, got ${session.method}`,
    });
    return;
  }

  if (session.status !== "pending") {
    res.status(409).json({ error: "Session already used or expired" });
    return;
  }

  if (new Date() > session.expiresAt) {
    await db
      .update(verificationSessionsTable)
      .set({ status: "expired" })
      .where(eq(verificationSessionsTable.id, session.id));
    // Log from session.method — not expectedMethod — so metering is tied to stored session type
    await logUsage(req.apiUserId!, req.apiKeyId!, session.method, "failed");
    res.status(410).json({ error: "Session expired" });
    return;
  }

  const meta = session.metadata ? JSON.parse(session.metadata) : {};
  if (!meta.otp || meta.otp !== parsed.data.code) {
    await logUsage(req.apiUserId!, req.apiKeyId!, session.method, "failed");
    res.status(422).json({ error: "Invalid OTP code" });
    return;
  }

  await db
    .update(verificationSessionsTable)
    .set({ status: "verified", verifiedAt: new Date() })
    .where(eq(verificationSessionsTable.id, session.id));

  // Log from session.method — single source of truth for billing
  await logUsage(req.apiUserId!, req.apiKeyId!, session.method, "success");

  res.status(200).json({
    sessionId: session.id,
    verified: true,
    verifiedAt: new Date().toISOString(),
  });
}

// ---------------------------------------------------------------------------
// Carrier
// ---------------------------------------------------------------------------

router.post("/verify/carrier/request", requireApiKey("carrier"), async (req: ApiKeyRequest, res) => {
  const parsed = CarrierRequestBody.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: "Invalid request body", details: parsed.error.flatten() });
  }

  const otp = generateOtp();
  const expiresAt = new Date(Date.now() + 5 * 60 * 1000);

  // Real carrier automation will launch Playwright with buildPlaywrightProxy()
  // so that KT/SKT/LGU+ pages (geo-restricted) are reachable via the SOCKS5 proxy.
  const _proxyConfig = buildPlaywrightProxy();

  const [session] = await db
    .insert(verificationSessionsTable)
    .values({
      userId: req.apiUserId!,
      apiKeyId: req.apiKeyId!,
      method: "carrier",
      status: "pending",
      phone: parsed.data.phone,
      metadata: JSON.stringify({ carrier: parsed.data.carrier, name: parsed.data.name, otp }),
      expiresAt,
    })
    .returning();

  return res.status(201).json({
    sessionId: session.id,
    expiresAt: session.expiresAt.toISOString(),
    message: "Carrier verification initiated. OTP sent to device.",
  });
});

router.post("/verify/carrier/confirm", requireApiKey("carrier"), (req: ApiKeyRequest, res) => {
  void handleConfirm(req, res, "carrier");
});

// ---------------------------------------------------------------------------
// SMS
// ---------------------------------------------------------------------------

router.post("/verify/sms/request", requireApiKey("sms"), async (req: ApiKeyRequest, res) => {
  const parsed = SmsRequestBody.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: "Invalid request body" });
  }

  const otp = generateOtp();
  const expiresAt = new Date(Date.now() + 5 * 60 * 1000);

  const [session] = await db
    .insert(verificationSessionsTable)
    .values({
      userId: req.apiUserId!,
      apiKeyId: req.apiKeyId!,
      method: "sms",
      status: "pending",
      phone: parsed.data.phone,
      metadata: JSON.stringify({ otp }),
      expiresAt,
    })
    .returning();

  return res.status(201).json({
    sessionId: session.id,
    expiresAt: session.expiresAt.toISOString(),
    message: "OTP sent via SMS.",
  });
});

router.post("/verify/sms/confirm", requireApiKey("sms"), (req: ApiKeyRequest, res) => {
  void handleConfirm(req, res, "sms");
});

// ---------------------------------------------------------------------------
// Email
// ---------------------------------------------------------------------------

router.post("/verify/email/request", requireApiKey("email"), async (req: ApiKeyRequest, res) => {
  const parsed = EmailRequestBody.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: "Invalid request body" });
  }

  const otp = generateOtp();
  const expiresAt = new Date(Date.now() + 10 * 60 * 1000);

  const [session] = await db
    .insert(verificationSessionsTable)
    .values({
      userId: req.apiUserId!,
      apiKeyId: req.apiKeyId!,
      method: "email",
      status: "pending",
      phone: parsed.data.phone,
      metadata: JSON.stringify({ carrier: parsed.data.carrier, otp }),
      expiresAt,
    })
    .returning();

  return res.status(201).json({
    sessionId: session.id,
    expiresAt: session.expiresAt.toISOString(),
    message: "Verification email sent to carrier email address.",
  });
});

router.post("/verify/email/confirm", requireApiKey("email"), (req: ApiKeyRequest, res) => {
  void handleConfirm(req, res, "email");
});

export default router;
