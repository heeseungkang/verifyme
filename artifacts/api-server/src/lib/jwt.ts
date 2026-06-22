import jwt from "jsonwebtoken";

const rawSecret = process.env.JWT_SECRET;

if (!rawSecret && process.env.NODE_ENV === "production") {
  console.error("FATAL: JWT_SECRET environment variable is required in production.");
  process.exit(1);
}

const JWT_SECRET = rawSecret ?? "verifyme-dev-secret-DO-NOT-USE-IN-PROD";
const JWT_EXPIRES_IN = "7d";

export interface JwtPayload {
  userId: string;
  email: string;
}

export function signToken(payload: JwtPayload): string {
  return jwt.sign(payload, JWT_SECRET, { expiresIn: JWT_EXPIRES_IN });
}

export function verifyToken(token: string): JwtPayload {
  return jwt.verify(token, JWT_SECRET) as JwtPayload;
}
