import { Request, Response, NextFunction } from "express";

/**
 * IP whitelist middleware for admin routes.
 *
 * Reads ADMIN_ALLOWED_IP from env (comma-separated list for multiple IPs).
 * In development (NODE_ENV !== "production") loopback is always allowed.
 *
 * Trusted-proxy handling:
 * The app sits behind a reverse proxy (Replit/Cloudflare). With `trust proxy`
 * enabled, Express's `req.ip` resolves to the LEFTMOST X-Forwarded-For entry,
 * which a client can spoof directly by setting that header. The LAST
 * (rightmost) entry in X-Forwarded-For is the one appended by the closest
 * proxy to the server, so we resolve the client IP from the rightmost entry
 * and never trust a client-supplied leftmost value.
 *
 * Fail-closed behavior:
 * When ADMIN_ALLOWED_IP is unset in production, admin routes are DENIED (not
 * silently opened to the internet). This prevents a misconfigured deploy from
 * exposing admin endpoints publicly.
 */
export function requireAdminIp(req: Request, res: Response, next: NextFunction): void {
  const isProd = process.env["NODE_ENV"] === "production";

  const allowedRaw = process.env["ADMIN_ALLOWED_IP"] ?? "";
  const allowed = allowedRaw
    .split(",")
    .map((ip) => ip.trim())
    .filter(Boolean);

  // Always allow loopback in dev
  if (!isProd) {
    allowed.push("127.0.0.1", "::1", "::ffff:127.0.0.1");
  }

  // Fail closed in production: without an explicit whitelist, deny everyone.
  // (In dev we don't gate this because loopback is included above.)
  if (isProd && allowed.length === 0) {
    res.status(403).json({
      error: "Access denied: ADMIN_ALLOWED_IP is not configured.",
    });
    return;
  }

  // Resolve the real client IP — rightmost X-Forwarded-For entry (appended by
  // the nearest proxy), falling back to socket/req.ip when no forwarding header
  // is present (e.g. direct local connections).
  const forwardedFor = (req.headers["x-forwarded-for"] as string | undefined) ?? "";
  const forwardedIps = forwardedFor
    .split(",")
    .map((ip) => ip.trim())
    .filter(Boolean);

  let clientIp = "";
  if (forwardedIps.length > 0) {
    clientIp = forwardedIps[forwardedIps.length - 1]!;
  } else {
    clientIp = (req.socket.remoteAddress ?? req.ip ?? "").replace(/^::ffff:/, "");
  }

  if (!allowed.includes(clientIp)) {
    res.status(403).json({ error: "Access denied: your IP is not authorized." });
    return;
  }

  next();
}
