/**
 * Carrier dispatcher + in-memory live-session store.
 *
 * Primary automations:
 *   kt/kt_mvno   → ktAccountsAutomation  (accounts.kt.com 통합 포털)
 *   skt/skt_mvno → sktMpostAutomation    (mpost.sktelecom.com 공인알림문자 포털, GROQ Vision 캡차)
 *   lgu/lgu_mvno → lguMpostAutomation    (mpost.uplus.co.kr 공인알림문자 포털)
 *
 * Fallback automations (primary 실패 시):
 *   kt/kt_mvno   → ktAutomation    (hauth.kt.com)
 *   skt/skt_mvno → sktAutomation   (auth.skt-id.co.kr)
 *   lgu/lgu_mvno → lguAutomation   (lguplus.com, reCAPTCHA 차단 가능성 있음)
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
import { lguMpostAutomation } from "./lgu_mpost";
import { sktMpostAutomation } from "./skt_mpost";
import { logger } from "../logger";
import { startCapture, setStep, stopCapture } from "../carrier-shots";

/**
 * Per-carrier primary automations (portal 미지정 시 carrier 코드 기반 기본값).
 *
 *   kt, kt_mvno  → ktAccountsAutomation  (통합 KT 포털)
 *   skt, skt_mvno → sktMpostAutomation  (SKT 공인알림문자 포털)
 *   lgu, lgu_mvno → lguMpostAutomation  (LG U+ 공인알림문자 포털)
 *
 * portal=kt 지정 시 (dashboard KT 탭): 모든 carrier → ktAccountsAutomation
 * portal=skt 지정 시: → sktMpostAutomation
 * portal=lgu 지정 시: → lguMpostAutomation
 */
const PRIMARY_AUTOMATIONS: Record<CarrierCode, CarrierAutomation> = {
  // KT 통합 포털 (accounts.kt.com) — KT 본회선 + KT 알뜰폰
  kt:       ktAccountsAutomation,
  kt_mvno:  ktAccountsAutomation,
  // SKT 공인알림문자 포털 (mpost.sktelecom.com) — SKT 본회선 + SKT 알뜰폰
  skt:      sktMpostAutomation,
  skt_mvno: sktMpostAutomation,
  // LGU+ 공인알림문자 포털 (mpost.uplus.co.kr) — LGU+ 본회선 + LGU+ 알뜰폰
  lgu:      lguMpostAutomation,
  lgu_mvno: lguMpostAutomation,
};

/**
 * portal 파라미터 → 해당 포털의 primary automation
 * KT 탭에서 SKT/LGU+ 통신사를 선택해도 accounts.kt.com 을 통해 인증하도록 강제할 수 있습니다.
 */
const PORTAL_AUTOMATIONS: Record<"kt" | "skt" | "lgu", CarrierAutomation> = {
  kt:  ktAccountsAutomation,
  skt: sktMpostAutomation,
  lgu: lguMpostAutomation,
};

/**
 * Carrier-specific fallback pages.
 * Enabled only when the primary automation fails.
 */
const ENABLE_CARRIER_FALLBACK = true;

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

  let page!: import("playwright").Page;
  let context!: import("playwright").BrowserContext;

  // portal 파라미터가 있으면 해당 포털 강제 사용, 없으면 carrier 코드 기반 기본값
  const primaryAutomation = params.portal
    ? PORTAL_AUTOMATIONS[params.portal]
    : PRIMARY_AUTOMATIONS[params.carrier];

  // confirmOtp는 page를 만든 바로 그 automation으로 해야 한다 (DOM이 일치).
  // 실제로 사용된 automation을 추적해 세션에 저장한다.
  let usedAutomation: CarrierAutomation = primaryAutomation;

  // Try primary automation
  try {
    ({ page, context } = await primaryAutomation.requestOtp(params, hooks));
    logger.info(
      { sessionId, carrier: params.carrier, automation: primaryAutomation.constructor?.name ?? "primary" },
      "OTP dispatched via primary automation",
    );
  } catch (primaryErr) {
    const primaryMsg = primaryErr instanceof Error ? primaryErr.message : String(primaryErr);
    const primaryCode = (primaryErr as { code?: string })?.code;

    // LGU+ anti-bot rejection (reCAPTCHA v3 score-based 401) cannot be recovered
    // by retrying the carrier-specific page — it hits the same reCAPTCHA wall and
    // wastes ~60s. Skip the fallback and surface the real cause immediately.
    // Scoped to LGU: KT/SKT also use "CAPTCHA" but for a widget-detected condition
    // where the carrier-specific fallback page may still succeed.
    const isAntiBot =
      primaryCode === "CAPTCHA" &&
      (params.carrier === "lgu" || params.carrier === "lgu_mvno");

    if (!ENABLE_CARRIER_FALLBACK || isAntiBot) {
      logger.warn(
        {
          sessionId,
          carrier: params.carrier,
          err: primaryMsg,
          code: primaryCode,
          reason: isAntiBot ? "anti-bot rejection — fallback cannot help" : "fallback disabled",
          attemptedPortal: primaryAutomation.portalId,
        },
        "Primary automation failed — not attempting fallback",
      );
      stopCapture(sessionId, isAntiBot ? "인증 차단됨 (anti-bot)" : "인증 요청 실패");
      // Attach which portal was tried so the caller can surface it to the operator.
      if (primaryErr instanceof Error) {
        (primaryErr as Error & { attemptedPortal?: string }).attemptedPortal =
          primaryAutomation.portalId;
      }
      throw primaryErr;
    }

    logger.warn(
      { sessionId, carrier: params.carrier, err: primaryMsg },
      "Primary automation failed — falling back to carrier-specific page",
    );

    // ── 중간 단계: portal=kt 일 때는 mpost 포털로 라우팅하지 않는다 ──────────
    // portal=kt 지정 시에는 accounts.kt.com 에서만 인증. 실패해도 mpost
    // (sktMpostAutomation / lguMpostAutomation) 로 넘기지 않는다.
    // portal 미지정(skt/lgu 탭 포함) 시에는 캐리어 전용 primary를 먼저 시도한다.
    let dispatched = false;
    if (params.portal && params.portal !== "kt") {
      const carrierPrimary = PRIMARY_AUTOMATIONS[params.carrier];
      if (carrierPrimary !== primaryAutomation) {
        try {
          setStep(sessionId, "캐리어 전용 포털로 재시도 중");
          logger.info(
            { sessionId, carrier: params.carrier },
            "Portal automation failed — trying carrier primary automation",
          );
          ({ page, context } = await carrierPrimary.requestOtp(params, hooks));
          usedAutomation = carrierPrimary;
          dispatched = true;
          logger.info({ sessionId, carrier: params.carrier }, "OTP dispatched via carrier primary automation");
        } catch (intermediateErr) {
          const iMsg = intermediateErr instanceof Error ? intermediateErr.message : String(intermediateErr);
          logger.warn(
            { sessionId, carrier: params.carrier, err: iMsg },
            "Carrier primary also failed — trying carrier fallback",
          );
        }
      }
    }

    if (!dispatched) {
      const fallback = FALLBACK_AUTOMATIONS[params.carrier];
      if (!fallback) throw primaryErr;

      setStep(sessionId, "대체 인증 경로로 재시도 중");
      try {
        ({ page, context } = await fallback.requestOtp(params, hooks));
      } catch (fallbackErr) {
        // Attach which portal was last attempted so callers can surface it.
        if (fallbackErr instanceof Error) {
          (fallbackErr as Error & { attemptedPortal?: string }).attemptedPortal =
            fallback.portalId;
        }
        logger.warn(
          {
            sessionId,
            carrier: params.carrier,
            err: fallbackErr instanceof Error ? fallbackErr.message : String(fallbackErr),
            attemptedPortal: fallback.portalId,
          },
          "Fallback automation also failed",
        );
        throw fallbackErr;
      }
      usedAutomation = fallback;
      logger.info({ sessionId, carrier: params.carrier }, "OTP dispatched via fallback automation");
    }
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
    automation: usedAutomation,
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

  // OTP 확인은 page를 만든 바로 그 automation으로 해야 한다 — page의 DOM은
  // 요청에 사용된 포털(예: KT 통합 포털 accounts.kt.com)의 구조이므로,
  // carrier 기준 automation(예: SKT mpost)으로 확인하면 셀렉터가 안 맞아 실패한다.
  if (!session.automation) {
    // 구버전/불완전 세션 방어 — uncaught TypeError 대신 명확한 에러
    throw new Error("SESSION_MISSING_AUTOMATION");
  }
  const verified = await session.automation.confirmOtp(session.page as Page, code);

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
