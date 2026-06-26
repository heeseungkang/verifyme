/**
 * CapSolver reCAPTCHA v3 Enterprise 토큰 해결 유틸리티
 *
 * LGU+ 본인인증 페이지(account.lguplus.com)의 SMS 발송 API는
 * reCAPTCHA v3 Enterprise 토큰을 Authorization으로 사용한다.
 * 브라우저 자동화 자체에서 발급된 토큰은 안티봇 점수가 낮아 401이 반환되므로,
 * CapSolver(실제 인간이 푼 토큰)를 통해 높은 점수의 토큰을 획득한다.
 *
 * siteKey: 6Ld4fggpAAAAAODGMQpX_Par556OowCjPfiJxNdf (LGU+ 계정 포털, 불변)
 */

import { logger } from "./logger";

const CAPSOLVER_API = "https://api.capsolver.com";
const POLL_INTERVAL_MS = 3_000;
const MAX_POLLS = 40; // 최대 120초 대기

export class CapSolverError extends Error {
  constructor(
    message: string,
    public readonly code: "NO_KEY" | "CREATE_FAILED" | "SOLVE_FAILED" | "TIMEOUT",
  ) {
    super(message);
    this.name = "CapSolverError";
  }
}

/**
 * reCAPTCHA v3 Enterprise 토큰을 CapSolver로 해결한다.
 *
 * @param websiteURL  - 토큰이 사용되는 페이지 URL (LGU+ 인증 페이지)
 * @param websiteKey  - reCAPTCHA Enterprise siteKey (LGU+ 하드코딩 값)
 * @param pageAction  - grecaptcha.enterprise.execute()에 전달하는 action 이름
 * @param minScore    - 최소 점수 (0.7 권장; 낮추면 성공률↑ 대신 점수↓)
 * @returns           - 해결된 reCAPTCHA 토큰 문자열
 */
export async function solveRecaptchaEnterprise(
  websiteURL: string,
  websiteKey: string,
  pageAction: string,
  minScore = 0.7,
): Promise<string> {
  const apiKey = process.env.CAPSOLVER_API_KEY;
  if (!apiKey) {
    throw new CapSolverError("CAPSOLVER_API_KEY 환경변수가 설정되지 않았습니다", "NO_KEY");
  }

  // ── 1. Task 생성 ──────────────────────────────────────────────────────────
  logger.info({ websiteURL, websiteKey: websiteKey.slice(0, 8) + "...", pageAction }, "CapSolver: reCAPTCHA Enterprise task 생성 중");

  const createBody = {
    clientKey: apiKey,
    task: {
      type: "ReCaptchaV3EnterpriseTaskProxyless",
      websiteURL,
      websiteKey,
      pageAction,
      minScore,
    },
  };

  const createRes = await fetch(`${CAPSOLVER_API}/createTask`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(createBody),
  }).then((r) => r.json() as Promise<{ errorId: number; errorDescription?: string; taskId?: string }>);

  if (createRes.errorId !== 0 || !createRes.taskId) {
    throw new CapSolverError(
      `CapSolver createTask 실패: ${createRes.errorDescription ?? "unknown"}`,
      "CREATE_FAILED",
    );
  }

  const taskId = createRes.taskId;
  logger.info({ taskId }, "CapSolver: task 생성 완료 — 결과 폴링 시작");

  // ── 2. 결과 폴링 ─────────────────────────────────────────────────────────
  for (let i = 0; i < MAX_POLLS; i++) {
    await new Promise((r) => setTimeout(r, POLL_INTERVAL_MS));

    const resultRes = await fetch(`${CAPSOLVER_API}/getTaskResult`, {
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

    if (resultRes.errorId !== 0) {
      throw new CapSolverError(
        `CapSolver getTaskResult 실패: ${resultRes.errorDescription ?? "unknown"}`,
        "SOLVE_FAILED",
      );
    }

    if (resultRes.status === "ready") {
      const token = resultRes.solution?.gRecaptchaResponse;
      if (!token) {
        throw new CapSolverError("CapSolver: 결과가 ready이지만 토큰이 없음", "SOLVE_FAILED");
      }
      logger.info({ taskId, tokenLen: token.length, pollCount: i + 1 }, "CapSolver: reCAPTCHA Enterprise 토큰 획득 완료");
      return token;
    }

    logger.debug({ taskId, attempt: i + 1, status: resultRes.status }, "CapSolver: 폴링 중");
  }

  throw new CapSolverError(
    `CapSolver 타임아웃 — ${MAX_POLLS * POLL_INTERVAL_MS / 1000}초 내에 해결되지 않음`,
    "TIMEOUT",
  );
}

/**
 * CapSolver 사용 가능 여부 확인 (API 키 설정 여부)
 */
export function isCapSolverAvailable(): boolean {
  return !!process.env.CAPSOLVER_API_KEY;
}
