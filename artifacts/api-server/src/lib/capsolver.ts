/**
 * reCAPTCHA v3 Enterprise 토큰 해결 유틸리티
 *
 * 우선순위: CapSolver → CapMonster → AZCaptcha → 2captcha
 * 각 서비스가 실패하면 다음 서비스로 자동 폴백한다.
 *
 * 환경변수:
 *   CAPSOLVER_API_KEY    — CapSolver 서비스 키 (최우선)
 *   CAPMONSTER_API_KEY   — CapMonster Cloud 키 (2순위, 2captcha 호환 API)
 *   AZCAPTCHA_API_KEY    — AZCaptcha 키 (3순위, 2captcha 호환 API)
 *   TWOCAPTCHA_API_KEY   — 2captcha 서비스 키 (최종 폴백)
 *
 * LGU+ siteKey: 6Ld4fggpAAAAAODGMQpX_Par556OowCjPfiJxNdf
 * LGU+ action : "login"
 */

import { logger } from "./logger";

const POLL_INTERVAL_MS = 3_000;
const MAX_POLLS = 40; // 최대 120초

export class CapSolverError extends Error {
  constructor(
    message: string,
    public readonly code: "NO_KEY" | "CREATE_FAILED" | "SOLVE_FAILED" | "TIMEOUT",
  ) {
    super(message);
    this.name = "CapSolverError";
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// 내부: CapSolver
// ─────────────────────────────────────────────────────────────────────────────

async function solveWithCapSolver(
  apiKey: string,
  websiteURL: string,
  websiteKey: string,
  pageAction: string,
  minScore: number,
): Promise<string> {
  const API = "https://api.capsolver.com";

  logger.info(
    { websiteKey: websiteKey.slice(0, 8) + "...", pageAction, service: "CapSolver" },
    "CapSolver: reCAPTCHA Enterprise task 생성 중",
  );

  const createRes = await fetch(`${API}/createTask`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      clientKey: apiKey,
      task: {
        type: "ReCaptchaV3EnterpriseTaskProxyless",
        websiteURL,
        websiteKey,
        pageAction,
        minScore,
      },
    }),
  }).then((r) => r.json() as Promise<{ errorId: number; errorDescription?: string; taskId?: string }>);

  if (createRes.errorId !== 0 || !createRes.taskId) {
    throw new CapSolverError(
      `CapSolver createTask 실패: ${createRes.errorDescription ?? "unknown"}`,
      "CREATE_FAILED",
    );
  }

  const taskId = createRes.taskId;
  logger.info({ taskId, service: "CapSolver" }, "CapSolver: task 생성 완료 — 결과 폴링 시작");

  for (let i = 0; i < MAX_POLLS; i++) {
    await new Promise((r) => setTimeout(r, POLL_INTERVAL_MS));
    const res = await fetch(`${API}/getTaskResult`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ clientKey: apiKey, taskId }),
    }).then(
      (r) =>
        r.json() as Promise<{
          errorId: number;
          errorDescription?: string;
          status?: string;
          solution?: { gRecaptchaResponse?: string };
        }>,
    );

    if (res.errorId !== 0) {
      throw new CapSolverError(`CapSolver getTaskResult 실패: ${res.errorDescription ?? "unknown"}`, "SOLVE_FAILED");
    }
    if (res.status === "ready") {
      const token = res.solution?.gRecaptchaResponse;
      if (!token) throw new CapSolverError("CapSolver: ready 상태지만 토큰 없음", "SOLVE_FAILED");
      logger.info({ taskId, tokenLen: token.length, pollCount: i + 1, service: "CapSolver" }, "reCAPTCHA Enterprise 토큰 획득 완료");
      return token;
    }
    logger.debug({ taskId, attempt: i + 1, status: res.status, service: "CapSolver" }, "CapSolver: 폴링 중");
  }
  throw new CapSolverError(`CapSolver 타임아웃 — ${(MAX_POLLS * POLL_INTERVAL_MS) / 1000}초 초과`, "TIMEOUT");
}

// ─────────────────────────────────────────────────────────────────────────────
// 내부: 2captcha 호환 API v1 (in.php / res.php)
//
// BASE_URL을 변경하면 CapMonster Cloud도 동일하게 지원.
// CapMonster: https://api.capmonster.cloud (2captcha 호환)
// 2captcha:   https://2captcha.com
//
// 전략: SOCKS5_PROXY_URL(한국 주거용 IP) 우선 → 실패 시 proxyless 폴백.
// reCAPTCHA Enterprise는 토큰 발급 IP와 요청 IP가 같아야 높은 점수가 나온다.
// SMS POST도 동일한 SOCKS5 IP를 통해 전송(lgu_account.ts)하여 IP 완전 일치.
// ─────────────────────────────────────────────────────────────────────────────

async function solveWith2CaptchaCompatible(
  apiKey: string,
  baseUrl: string,
  serviceName: string,
  websiteURL: string,
  websiteKey: string,
  pageAction: string,
  _minScore: number,
): Promise<string> {
  const effectiveMinScore = 0.9;

  // SOCKS5 프록시 파라미터 추출
  let proxyParams: Record<string, string> | null = null;
  const socks5Raw = process.env.SOCKS5_PROXY_URL;
  if (socks5Raw) {
    try {
      const u = new URL(socks5Raw);
      const proxyStr = `${u.hostname}:${u.port}`;
      proxyParams = { proxy: proxyStr, proxytype: "SOCKS5" };
      if (u.username) proxyParams.proxylogin = decodeURIComponent(u.username);
      if (u.password) proxyParams.proxypassword = decodeURIComponent(u.password);
    } catch {
      // 파싱 실패 시 proxyless
    }
  }

  const useProxy = proxyParams !== null;
  logger.info(
    { websiteKey: websiteKey.slice(0, 8) + "...", pageAction, effectiveMinScore, useProxy, service: serviceName },
    `${serviceName}: reCAPTCHA Enterprise task 생성 중`,
  );

  async function createTask(withProxy: boolean): Promise<string> {
    const params = new URLSearchParams({
      key: apiKey,
      method: "userrecaptcha",
      googlekey: websiteKey,
      pageurl: websiteURL,
      version: "v3",
      action: pageAction,
      min_score: String(effectiveMinScore),
      enterprise: "1",
      json: "1",
      ...(withProxy && proxyParams ? proxyParams : {}),
    });
    const r = await fetch(`${baseUrl}/in.php`, {
      method: "POST",
      body: params,
    }).then((res) => res.json() as Promise<{ status: number; request: string }>);

    if (r.status !== 1) {
      throw new CapSolverError(
        `${serviceName} in.php 실패 (proxy=${withProxy}): ${r.request}`,
        "CREATE_FAILED",
      );
    }
    logger.info({ taskId: r.request, useProxy: withProxy, service: serviceName }, `${serviceName}: task 생성 완료 — 결과 폴링 시작`);
    return r.request;
  }

  // proxy 우선 시도, 실패 시 proxyless 폴백
  let taskId: string;
  let actuallyUsedProxy = false;
  if (useProxy) {
    try {
      taskId = await createTask(true);
      actuallyUsedProxy = true;
    } catch (e) {
      logger.warn({ err: String(e) }, `${serviceName} proxy task 실패 — proxyless 폴백`);
      taskId = await createTask(false);
    }
  } else {
    taskId = await createTask(false);
  }

  // 결과 폴링 (res.php)
  for (let i = 0; i < MAX_POLLS; i++) {
    await new Promise((r) => setTimeout(r, POLL_INTERVAL_MS));
    const r = await fetch(
      `${baseUrl}/res.php?key=${apiKey}&action=get&id=${taskId}&json=1`,
    ).then((res) => res.json() as Promise<{ status: number; request: string }>);

    if (r.status === 1) {
      const token = r.request;
      logger.info(
        { taskId, tokenLen: token.length, pollCount: i + 1, useProxy: actuallyUsedProxy, service: serviceName },
        "reCAPTCHA Enterprise 토큰 획득 완료",
      );
      return token;
    }
    if (r.request !== "CAPCHA_NOT_READY") {
      throw new CapSolverError(`${serviceName} res.php 오류: ${r.request}`, "SOLVE_FAILED");
    }
    logger.debug({ taskId, attempt: i + 1, service: serviceName }, `${serviceName}: 폴링 중`);
  }
  throw new CapSolverError(`${serviceName} 타임아웃 — ${(MAX_POLLS * POLL_INTERVAL_MS) / 1000}초 초과`, "TIMEOUT");
}

// ─────────────────────────────────────────────────────────────────────────────
// 공개 API
// ─────────────────────────────────────────────────────────────────────────────

/**
 * reCAPTCHA v3 Enterprise 토큰 해결.
 * CapSolver → CapMonster → 2captcha 순서로 시도한다.
 */
export async function solveRecaptchaEnterprise(
  websiteURL: string,
  websiteKey: string,
  pageAction: string,
  minScore = 0.7,
): Promise<string> {
  const capsolverKey  = process.env.CAPSOLVER_API_KEY;
  const capmonsterKey = process.env.CAPMONSTER_API_KEY;
  const azcaptchaKey  = process.env.AZCAPTCHA_API_KEY;
  const twocaptchaKey = process.env.TWOCAPTCHA_API_KEY;

  if (!capsolverKey && !capmonsterKey && !azcaptchaKey && !twocaptchaKey) {
    throw new CapSolverError(
      "CAPSOLVER_API_KEY / CAPMONSTER_API_KEY / AZCAPTCHA_API_KEY / TWOCAPTCHA_API_KEY 중 하나가 필요합니다",
      "NO_KEY",
    );
  }

  // 1순위: AZCaptcha (2captcha 호환 API) — 사용자 지정 우선
  if (azcaptchaKey) {
    try {
      return await solveWith2CaptchaCompatible(
        azcaptchaKey,
        "https://azcaptcha.com",
        "AZCaptcha",
        websiteURL,
        websiteKey,
        pageAction,
        minScore,
      );
    } catch (e) {
      logger.warn({ err: String(e) }, "AZCaptcha 실패 — 다음 서비스로 폴백");
    }
  }

  // 2순위: CapSolver
  if (capsolverKey) {
    try {
      return await solveWithCapSolver(capsolverKey, websiteURL, websiteKey, pageAction, minScore);
    } catch (e) {
      logger.warn({ err: String(e) }, "CapSolver 실패 — 다음 서비스로 폴백");
    }
  }

  // 3순위: CapMonster (2captcha 호환 API)
  if (capmonsterKey) {
    try {
      return await solveWith2CaptchaCompatible(
        capmonsterKey,
        "https://api.capmonster.cloud",
        "CapMonster",
        websiteURL,
        websiteKey,
        pageAction,
        minScore,
      );
    } catch (e) {
      logger.warn({ err: String(e) }, "CapMonster 실패 — 2captcha로 폴백");
    }
  }

  // 4순위: 2captcha
  if (!twocaptchaKey) {
    throw new CapSolverError("모든 캡차 서비스 실패 — 사용 가능한 키 없음", "NO_KEY");
  }
  return await solveWith2CaptchaCompatible(
    twocaptchaKey,
    "https://2captcha.com",
    "2captcha",
    websiteURL,
    websiteKey,
    pageAction,
    minScore,
  );
}

/**
 * 캡차 해결 서비스 사용 가능 여부 (하나라도 키가 있으면 true)
 */
export function isCapSolverAvailable(): boolean {
  return !!(
    process.env.CAPSOLVER_API_KEY ||
    process.env.CAPMONSTER_API_KEY ||
    process.env.AZCAPTCHA_API_KEY ||
    process.env.TWOCAPTCHA_API_KEY
  );
}
