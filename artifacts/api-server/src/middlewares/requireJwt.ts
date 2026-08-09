import { Request, Response, NextFunction } from "express";
import { verifyToken } from "../lib/jwt";
import { db, usersTable } from "@workspace/db";
import { eq } from "drizzle-orm";

export interface AuthRequest extends Request {
  userId?: string;
  userEmail?: string;
}

export async function requireJwt(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
  const auth = req.headers.authorization;
  if (!auth || !auth.startsWith("Bearer ")) {
    res.status(401).json({ error: "Authorization header required" });
    return;
  }
  const token = auth.slice(7);
  try {
    const payload = verifyToken(token);
    req.userId = payload.userId;
    req.userEmail = payload.email;

    // Verify the token's version still matches the DB value.
    // This allows immediate invalidation of all tokens on password reset.
    // Tokens issued before this field was added (tokenVersion === undefined)
    // are treated as version 0 and compared against the stored value.
    {
      const tokenVer = payload.tokenVersion ?? 0;
      const [user] = await db
        .select({ tokenVersion: usersTable.tokenVersion })
        .from(usersTable)
        .where(eq(usersTable.id, payload.userId))
        .limit(1);

      if (!user || user.tokenVersion !== tokenVer) {
        res.status(401).json({ error: "Token has been invalidated. Please log in again." });
        return;
      }
    }

    next();
  } catch {
    res.status(401).json({ error: "Invalid or expired token" });
  }
}
