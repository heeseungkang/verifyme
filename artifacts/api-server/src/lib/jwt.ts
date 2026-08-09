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
  /** Snapshot of users.token_version at sign time. requireJwt rejects tokens
   *  where this no longer matches the DB value (e.g. after password reset). */
  tokenVersion?: number;
}

export function signToken(payload: JwtPayload, expiresIn: Expiry = JWT_EXPIRES_IN): string {
  return jwt.sign(payload, JWT_SECRET, { expiresIn });
}

export function verifyToken(token: string): JwtPayload {
  return jwt.verify(token, JWT_SECRET) as JwtPayload;
}

/**
 * OAuth state/CSRF 토큰용 범용 sign/verify (로그인 전이라 userId가 없는 상태에서도 사용 가능).
 * 짧은 만료시간으로 발급하여 authorize 요청 ↔ callback 사이의 위조를 방지한다.
 */
export function signStatePayload(payload: Record<string, unknown>, expiresIn: Expiry = "10m"): string {
  return jwt.sign(payload, JWT_SECRET, { expiresIn });
}

export function verifyStatePayload<T = Record<string, unknown>>(token: string): T {
  return jwt.verify(token, JWT_SECRET) as T;
}
