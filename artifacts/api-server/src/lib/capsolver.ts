/**
 * reCAPTCHA v3 Enterprise 토큰 해결 유틸리티
 *
 * CapSolver 또는 2captcha 중 설정된 서비스로 토큰을 해결한다.
 * CapSolver가 실패하면 2captcha로 자동 폴백한다.
 *
 * 환경변수:
 *   CAPSOLVER_API_KEY  — CapSolver 서비스 키 (우선)
 *   TWOCAPTCHA_API_KEY — 2captcha 서비스 키 (폴백)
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
// 내부: 2captcha (ProxyLess 버전)
//
// 2captcha 계정이 proxy task를 지원하지 않으므로 항상 ProxyLess 타입을 사용한다.
// ─────────────────────────────────────────────────────────────────────────────

async function solveWith2Captcha(
  apiKey: string,
  websiteURL: string,
  websiteKey: string,
  pageAction: string,
  minScore: number,
): Promise<string> {
  const API = "https://api.2captcha.com";
  const taskType = "RecaptchaV3TaskProxyless";
  const effectiveMinScore = 0.3;

  logger.info(
    { websiteKey: websiteKey.slice(0, 8) + "...", pageAction, taskType, effectiveMinScore, service: "2captcha" },
    "2captcha: reCAPTCHA Enterprise task 생성 중",
  );

  const createRes = await fetch(`${API}/createTask`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      clientKey: apiKey,
      task: {
        type: taskType,
        websiteURL,
        websiteKey,
        pageAction,
        minScore: effectiveMinScore,
        isEnterprise: true,
      },
    }),
  }).then((r) => r.json() as Promise<{ errorId: number; errorDescription?: string; taskId?: string }>);

  if (createRes.errorId !== 0 || !createRes.taskId) {
    throw new CapSolverError(
      `2captcha createTask 실패: ${createRes.errorDescription ?? "unknown"}`,
      "CREATE_FAILED",
    );
  }

  const taskId = createRes.taskId;
  logger.info({ taskId, service: "2captcha" }, "2captcha: task 생성 완료 — 결과 폴링 시작");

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
      throw new CapSolverError(`2captcha getTaskResult 실패: ${res.errorDescription ?? "unknown"}`, "SOLVE_FAILED");
    }
    if (res.status === "ready") {
      const token = res.solution?.gRecaptchaResponse;
      if (!token) throw new CapSolverError("2captcha: ready 상태지만 토큰 없음", "SOLVE_FAILED");
      logger.info({ taskId, tokenLen: token.length, pollCount: i + 1, service: "2captcha" }, "reCAPTCHA Enterprise 토큰 획득 완료");
      return token;
    }
    logger.debug({ taskId, attempt: i + 1, status: res.status, service: "2captcha" }, "2captcha: 폴링 중");
  }
  throw new CapSolverError(`2captcha 타임아웃 — ${(MAX_POLLS * POLL_INTERVAL_MS) / 1000}초 초과`, "TIMEOUT");
}

// ─────────────────────────────────────────────────────────────────────────────
// 공개 API
// ─────────────────────────────────────────────────────────────────────────────

/**
 * reCAPTCHA v3 Enterprise 토큰 해결.
 * CapSolver → 실패 시 2captcha 순서로 시도한다.
 */
export async function solveRecaptchaEnterprise(
  websiteURL: string,
  websiteKey: string,
  pageAction: string,
  minScore = 0.7,
): Promise<string> {
  const capsolverKey = process.env.CAPSOLVER_API_KEY;
  const twocaptchaKey = process.env.TWOCAPTCHA_API_KEY;

  if (!capsolverKey && !twocaptchaKey) {
    throw new CapSolverError(
      "CAPSOLVER_API_KEY 또는 TWOCAPTCHA_API_KEY 환경변수가 필요합니다",
      "NO_KEY",
    );
  }

  // CapSolver 우선 시도
  if (capsolverKey) {
    try {
      return await solveWithCapSolver(capsolverKey, websiteURL, websiteKey, pageAction, minScore);
    } catch (e) {
      if (!twocaptchaKey) throw e;
      logger.warn({ err: String(e) }, "CapSolver 실패 — 2captcha로 폴백");
    }
  }

  // 2captcha 폴백
  return await solveWith2Captcha(twocaptchaKey!, websiteURL, websiteKey, pageAction, minScore);
}

/**
 * 캡차 해결 서비스 사용 가능 여부 (둘 중 하나라도 키가 있으면 true)
 */
export function isCapSolverAvailable(): boolean {
  return !!(process.env.CAPSOLVER_API_KEY || process.env.TWOCAPTCHA_API_KEY);
}
