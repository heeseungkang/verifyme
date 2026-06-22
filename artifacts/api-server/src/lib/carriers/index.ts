/**
 * Carrier dispatcher + in-memory live-session store.
 *
 * Playwright Page objects cannot be serialised to the DB. We keep a
 * Map<sessionId, LiveCarrierSession> in process memory.  Session metadata
 * (status, carrier, phone last-4, expiry) is also persisted in the DB so
 * that /status queries work even without an in-memory entry (e.g., after
 * restart the DB shows it as expired).
 *
 * Cleanup: a 60-second interval closes browser contexts for any session
 * whose expiresAt has passed.
 */

import type { Page } from "playwright";
import type { CarrierCode, CarrierRequestParams, LiveCarrierSession } from "./types";
import { ktAutomation } from "./kt";
import { sktAutomation } from "./skt";
import { lguAutomation } from "./lgu";
import { logger } from "../logger";

const AUTOMATIONS = {
  kt: ktAutomation,
  skt: sktAutomation,
  lgu: lguAutomation,
} as const;

const SESSION_TTL_MS = 5 * 60 * 1000; // 5 minutes

const liveSessions = new Map<string, LiveCarrierSession>();

export function getLiveSession(sessionId: string): LiveCarrierSession | undefined {
  return liveSessions.get(sessionId);
}

export function setLiveSession(sessionId: string, session: LiveCarrierSession): void {
  liveSessions.set(sessionId, session);
}

export function removeLiveSession(sessionId: string): void {
  const s = liveSessions.get(sessionId);
  if (s) {
    s.context.close().catch(() => {});
    liveSessions.delete(sessionId);
  }
}

/** Launch OTP flow for a carrier and return the live session. */
export async function startCarrierVerification(
  sessionId: string,
  params: CarrierRequestParams,
): Promise<LiveCarrierSession> {
  const automation = AUTOMATIONS[params.carrier];
  if (!automation) {
    throw new Error(`Unsupported carrier: ${params.carrier}`);
  }

  const expiresAt = new Date(Date.now() + SESSION_TTL_MS);
  const { page, context } = await automation.requestOtp(params);

  const session: LiveCarrierSession = {
    page,
    context,
    carrier: params.carrier,
    params,
    status: "awaiting_otp",
    expiresAt,
  };

  liveSessions.set(sessionId, session);
  return session;
}

/** Submit OTP for an in-progress carrier session. */
export async function confirmCarrierVerification(
  sessionId: string,
  code: string,
): Promise<{ verified: boolean }> {
  const session = liveSessions.get(sessionId);
  if (!session) {
    throw new Error("SESSION_NOT_FOUND");
  }
  if (session.status !== "awaiting_otp") {
    throw new Error(`SESSION_INVALID_STATUS:${session.status}`);
  }
  if (new Date() > session.expiresAt) {
    removeLiveSession(sessionId);
    throw new Error("SESSION_EXPIRED");
  }

  const automation = AUTOMATIONS[session.carrier];
  const verified = await automation.confirmOtp(session.page as Page, code);

  session.status = verified ? "verified" : "failed";
  if (!verified) {
    session.error = "OTP verification failed";
  }

  setTimeout(() => removeLiveSession(sessionId), 30_000);

  return { verified };
}

// Periodic cleanup of expired sessions
setInterval(() => {
  const now = new Date();
  for (const [id, session] of liveSessions) {
    if (now > session.expiresAt) {
      logger.info({ sessionId: id }, "Cleaning up expired carrier session");
      removeLiveSession(id);
    }
  }
}, 60_000);
