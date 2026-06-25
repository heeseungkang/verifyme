/**
 * Carrier dispatcher + in-memory live-session store.
 *
 * Primary automation: ktAccountsAutomation — unified portal for all carriers
 * which is a unified KT portal with a carrier dropdown supporting all carriers
 * (KT, SKT, LGU+, and their MVNO variants).
 *
 * Fallback automations (carrier-specific pages, kept for resilience):
 *   kt/kt_mvno   → ktAutomation    (hauth.kt.com)
 *   skt/skt_mvno → sktAutomation   (auth.skt-id.co.kr)
 *   lgu/lgu_mvno → lguAutomation   (lguplus.com)
 *
 * Playwright Page objects cannot be serialised to the DB. We keep a
 * Map<sessionId, LiveCarrierSession> in process memory. Session metadata
 * (status, carrier, phone last-4, expiry) is also persisted in the DB so
 * that /status queries work even without an in-memory entry.
 *
 * Proxy: each new browser context randomly picks one of the configured
 * SOCKS5_PROXY_URL, SOCKS5_PROXY_URL2, … proxies (see browser-pool.ts).
 *
 * Cleanup: a 60-second interval closes browser contexts for expired sessions.
 */

import type { Page } from "playwright";
import type { CarrierCode, CarrierAutomation, CarrierRequestParams, LiveCarrierSession, RequestOtpHooks } from "./types";
import { ktAccountsAutomation } from "./kt_accounts";
import { ktAutomation } from "./kt";
import { sktAutomation } from "./skt";
import { lguAutomation } from "./lgu";
import { logger } from "../logger";
import { startCapture, setStep, stopCapture } from "../carrier-shots";

/**
 * Primary automation for all carriers — the unified portal
 * has a carrier dropdown that handles KT, SKT, LGU+, and all MVNO variants.
 */
const PRIMARY_AUTOMATION: CarrierAutomation = ktAccountsAutomation;

/**
 * Carrier-specific fallback pages, kept for later (SKT/LGU+ rollout).
 *
 * DISABLED for now: the unified KT portal is the only supported path. When the
 * primary fails we want the real KT error to surface ("인증번호 요청 중 오류",
 * "한국모바일인증 차단", etc.) instead of silently navigating to the broken
 * carrier-specific LGU+/SKT sites — which confused users into thinking the flow
 * had jumped to a different carrier. Flip ENABLE_CARRIER_FALLBACK to re-enable
 * once those pages are fixed.
 */
const ENABLE_CARRIER_FALLBACK = false;

const FALLBACK_AUTOMATIONS: Record<CarrierCode, CarrierAutomation> = {
  kt:       ktAutomation,
  skt:      sktAutomation,
  lgu:      lguAutomation,
  kt_mvno:  ktAutomation,
  skt_mvno: sktAutomation,
  lgu_mvno: lguAutomation,
};

const SESSION_TTL_MS = 5 * 60 * 1000; // 5 minutes

const liveSessions = new Map<string, LiveCarrierSession>();

export function getLiveSession(sessionId: string): LiveCarrierSession | undefined {
  return liveSessions.get(sessionId);
}

export function setLiveSession(sessionId: string, session: LiveCarrierSession): void {
  liveSessions.set(sessionId, session);
}

export function removeLiveSession(sessionId: string): void {
  stopCapture(sessionId);
  const s = liveSessions.get(sessionId);
  if (s) {
    s.context.close().catch(() => {});
    liveSessions.delete(sessionId);
  }
}

/**
 * Launch OTP flow for a carrier and return the live session.
 *
 * Tries the primary automation first.
 * Falls back to the carrier-specific automation on failure.
 *
 * @param onOtpDispatched  Called immediately after OTP SMS is dispatched.
 *   Use this to persist the awaiting_otp state to the DB before the
 *   promise settles.
 */
export async function startCarrierVerification(
  sessionId: string,
  params: CarrierRequestParams,
  onOtpDispatched: (sessionId: string) => Promise<void>,
): Promise<LiveCarrierSession> {
  const expiresAt = new Date(Date.now() + SESSION_TTL_MS);

  // Live screenshot hooks — attach the page to the capture store and surface
  // progress labels so the dashboard test panel can watch in real time.
  const hooks: RequestOtpHooks = {
    onPage: (p) => startCapture(sessionId, p),
    setStep: (step) => setStep(sessionId, step),
  };

  let page: import("playwright").Page;
  let context: import("playwright").BrowserContext;

  // Try primary automation
  try {
    ({ page, context } = await PRIMARY_AUTOMATION.requestOtp(params, hooks));
    logger.info({ sessionId, carrier: params.carrier }, "OTP dispatched via primary automation");
  } catch (primaryErr) {
    const primaryMsg = primaryErr instanceof Error ? primaryErr.message : String(primaryErr);

    // KT-only mode: do NOT fall back to the carrier-specific pages. Surface the
    // real KT portal error so the user sees what actually happened instead of
    // the flow silently jumping to the broken LGU+/SKT sites.
    if (!ENABLE_CARRIER_FALLBACK) {
      logger.warn(
        { sessionId, carrier: params.carrier, err: primaryMsg },
        "Primary (KT portal) automation failed — fallback disabled, surfacing KT error",
      );
      stopCapture(sessionId, "인증 요청 실패");
      throw primaryErr;
    }

    logger.warn(
      { sessionId, carrier: params.carrier, err: primaryMsg },
      "Primary automation failed — falling back to carrier-specific page",
    );

    const fallback = FALLBACK_AUTOMATIONS[params.carrier];
    if (!fallback) throw primaryErr;

    setStep(sessionId, "대체 인증 경로로 재시도 중");
    ({ page, context } = await fallback.requestOtp(params, hooks));
    logger.info({ sessionId, carrier: params.carrier }, "OTP dispatched via fallback automation");
  }

  // Persist awaiting_otp state to DB
  await onOtpDispatched(sessionId).catch((err) => {
    logger.warn({ sessionId, err }, "DB update for awaiting_otp failed — proceeding anyway");
  });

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

  // Use primary automation's confirmOtp (same page is kept alive)
  const verified = await PRIMARY_AUTOMATION.confirmOtp(session.page as Page, code).catch(async (err) => {
    // If primary confirm fails for some reason, try fallback's confirmOtp
    logger.warn({ sessionId, err: err?.message }, "Primary confirmOtp threw — trying fallback");
    const fallback = FALLBACK_AUTOMATIONS[session.carrier];
    return fallback.confirmOtp(session.page as Page, code);
  });

  session.status = verified ? "verified" : "failed";
  if (!verified) {
    session.error = "OTP verification failed";
  }

  stopCapture(sessionId, verified ? "본인인증 완료" : "인증번호 불일치");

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
