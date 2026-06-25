import { Request, Response, NextFunction } from "express";

/**
 * IP whitelist middleware for admin routes.
 *
 * Reads ADMIN_ALLOWED_IP from env (comma-separated list for multiple IPs).
 * In development (NODE_ENV !== "production") localhost is always allowed.
 *
 * Behind Replit's reverse proxy, the real client IP comes from X-Forwarded-For.
 * Express trust proxy is set in app.ts so req.ip already resolves correctly.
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

  // req.ip is resolved after trust proxy is applied
  const clientIp = req.ip ?? "";

  // Also check the raw X-Forwarded-For header as a fallback
  const forwardedFor = (req.headers["x-forwarded-for"] as string | undefined)
    ?.split(",")[0]
    ?.trim() ?? "";

  const isAllowed =
    allowed.length === 0 || // no restriction configured
    allowed.includes(clientIp) ||
    allowed.includes(forwardedFor);

  if (!isAllowed) {
    res.status(403).json({ error: "Access denied: your IP is not authorized." });
    return;
  }

  next();
}
