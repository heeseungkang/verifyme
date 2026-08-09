import { Response, NextFunction } from "express";
import { db, usersTable } from "@workspace/db";
import { eq } from "drizzle-orm";
import { verifyToken } from "../lib/jwt";
import type { AuthRequest } from "./requireJwt";

/**
 * Middleware: requires a valid JWT **and** isAdmin=true on the user record.
 * Attach userId + userEmail to req, same as requireJwt.
 */
export async function requireAdmin(
  req: AuthRequest,
  res: Response,
  next: NextFunction,
): Promise<void> {
  const auth = req.headers.authorization;
  if (!auth?.startsWith("Bearer ")) {
    res.status(401).json({ error: "Authorization header required" });
    return;
  }

  let payload: { userId: string; email: string };
  try {
    payload = verifyToken(auth.slice(7));
  } catch {
    res.status(401).json({ error: "Invalid or expired token" });
    return;
  }

  const [user] = await db
    .select({ id: usersTable.id, email: usersTable.email, isAdmin: usersTable.isAdmin, tokenVersion: usersTable.tokenVersion })
    .from(usersTable)
    .where(eq(usersTable.id, payload.userId))
    .limit(1);

  if (!user) {
    res.status(401).json({ error: "User not found" });
    return;
  }
  if (!user.isAdmin) {
    res.status(403).json({ error: "Admin access required" });
    return;
  }

  // Verify token version so password reset invalidates admin sessions too.
  const tokenVer = (payload as { tokenVersion?: number }).tokenVersion ?? 0;
  if (user.tokenVersion !== tokenVer) {
    res.status(401).json({ error: "Token has been invalidated. Please log in again." });
    return;
  }

  req.userId = user.id;
  req.userEmail = user.email;
  next();
}
