import { Request, Response, NextFunction } from "express";
import { logger } from "../lib/logger";

/**
 * IP whitelist middleware for admin routes.
 *
 * Reads ADMIN_ALLOWED_IP from env (comma-separated list for multiple IPs).
 * In development (NODE_ENV !== "production") localhost is always allowed.
 *
 * SECURITY NOTES:
 * - app.ts sets `trust proxy: 1` so Express resolves `req.ip` from the single
 *   trusted reverse-proxy hop (Cloudflare/Replit edge).  With exactly 1 trusted
 *   hop, Express uses the second-to-last XFF entry — the one the trusted proxy
 *   appended — which is the real client IP.  A client cannot spoof this by
 *   prepending values because Express discards client-supplied leading entries
 *   beyond the trusted-hop count.
 * - We intentionally do NOT read req.headers["x-forwarded-for"] directly.
 *   That header is fully attacker-controlled and must never be used for
 *   access-control decisions; reading it would let any client bypass the
 *   whitelist by setting the header to a whitelisted IP.
 * - An empty ADMIN_ALLOWED_IP in production blocks all IPs (fail-closed).
 *   Configure the env var before enabling admin routes in production.
 */
export function requireAdminIp(req: Request, res: Response, next: NextFunction): void {
  const allowedRaw = process.env["ADMIN_ALLOWED_IP"] ?? "";
  const allowed = allowedRaw
    .split(",")
    .map((ip) => ip.trim())
    .filter(Boolean);

  // Always allow loopback in dev
  const isDev = process.env["NODE_ENV"] !== "production";
  if (isDev) {
    allowed.push("127.0.0.1", "::1", "::ffff:127.0.0.1");
  }

  // Fail-closed: if no IPs are configured in production, block everything and
  // emit a loud warning so operators know the env var must be set.
  if (allowed.length === 0) {
    logger.warn("ADMIN_ALLOWED_IP is not configured — all admin requests are blocked (fail-closed).");
    res.status(403).json({ error: "Access denied: admin IP whitelist is not configured." });
    return;
  }

  // req.ip is set by Express using the trust-proxy setting from app.ts.
  // With `trust proxy: 1` this is the real client IP as reported by the one
  // trusted proxy; it cannot be injected via a client-supplied XFF header.
  const clientIp = req.ip ?? "";

  if (!allowed.includes(clientIp)) {
    res.status(403).json({ error: "Access denied: your IP is not authorized." });
    return;
  }

  next();
}
