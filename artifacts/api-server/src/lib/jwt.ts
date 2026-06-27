import jwt, { type SignOptions } from "jsonwebtoken";

const rawSecret = process.env.JWT_SECRET;

if (!rawSecret && process.env.NODE_ENV === "production") {
  console.error("FATAL: JWT_SECRET environment variable is required in production.");
  process.exit(1);
}

const JWT_SECRET = rawSecret ?? "verifyme-dev-secret-DO-NOT-USE-IN-PROD";
type Expiry = NonNullable<SignOptions["expiresIn"]>;
const JWT_EXPIRES_IN: Expiry = "7d";

export interface JwtPayload {
  userId: string;
  email: string;
  impersonatedBy?: string;
}

export function signToken(payload: JwtPayload, expiresIn: Expiry = JWT_EXPIRES_IN): string {
  return jwt.sign(payload, JWT_SECRET, { expiresIn });
}

export function verifyToken(token: string): JwtPayload {
  return jwt.verify(token, JWT_SECRET) as JwtPayload;
}
