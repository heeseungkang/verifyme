/**
 * 운전면허증 진위확인 자동화 — 공동인증서(P12) 방식
 *
 * 대상 사이트: https://www.safedriving.or.kr
 * 흐름:
 *   1. 진위확인 페이지 접속 → anyidAuthLogin 리다이렉트
 *   2. 이름 + 주민번호 입력
 *   3. 공동인증서(P12) 업로드 + 암호 입력
 *   4. 운전면허번호 / 생년월일 / 암호일련번호 입력
 *   5. AI OCR 캡차 해결 (다중 솔버 순차 시도, 정확도+속도 순)
 *   6. 결과 파싱
 *
 * 환경변수:
 *   CERT_P12_B64 : P12 인증서 Base64 (필수)
 *   CERT_PASS    : 인증서 암호 (필수)
 *   GROQ_API_KEY, GITHUB_TOKEN, CEREBRAS_API_KEY, GEMINI_API_KEY,
 *   OPENAI_API_KEY, CLOUDFLARE_API_TOKEN, CLOUDFLARE_ACCOUNT_ID (캡차 솔버, 순차 폴백)
 */

import { writeFileSync, unlinkSync, existsSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import type { Page } from "playwright";
import { logger } from "./logger";
import { browserPool } from "./browser-pool";
import { startCapture, stopCapture } from "./carrier-shots";

// ---------------------------------------------------------------------------
// 상수
// ---------------------------------------------------------------------------
const MAIN_URL =
  "https://www.safedriving.or.kr/drvLicnsCertInfo/selectDrvLicnsCertInfo.do?menuCd=MN-PO-1241";
const NAV_TIMEOUT      = 45_000;
const DOM_TIMEOUT      = 20_000;
const MAX_CAPTCHA_TRIES = 10;

const GROQ_URL     = "https://api.groq.com/openai/v1/chat/completions";
const GEMINI_URL   = "https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent";
const OPENAI_URL   = "https://api.openai.com/v1/chat/completions";
const GITHUB_URL   = "https://models.github.ai/inference/chat/completions";
const CEREBRAS_URL = "https://api.cerebras.ai/v1/chat/completions";

function cfAiUrl(model: string): string {
  const accountId = process.env.CLOUDFLARE_ACCOUNT_ID;
  if (!accountId) throw new DriverLicenseError("CLOUDFLARE_ACCOUNT_ID 미설정", "CAPTCHA_FAILED");
  return `https://api.cloudflare.com/client/v4/accounts/${accountId}/ai/run/${model}`;
}

// 주의: 예시 문자열(few-shot)을 넣지 말 것 — 비전 모델이 이미지를 읽지 않고
// 예시 형식(예: 소문자-대문자-숫자 반복 패턴)에 앵커링되어 할루시네이션하는
// 현상이 실측으로 확인됨 (groq가 매번 예시와 동일한 문자클래스 패턴을 반환).
const CAPTCHA_PROMPT =
  "이 이미지는 왜곡된 영문자/숫자로 구성된 웹사이트 보안문자(CAPTCHA)입니다. " +
  "이미지 픽셀을 주의 깊게 관찰하여 실제로 보이는 문자만 정확히 읽어 주세요. " +
  "글자 수는 이미지마다 다를 수 있습니다. 대소문자를 구별하고, 보이는 문자만 공백 없이 그대로 출력하세요. " +
  "이미지를 읽을 수 없거나 확신이 없으면 다른 설명 없이 정확히 'UNKNOWN'만 출력하세요. " +
  "그 외의 설명, 사과, 부연 텍스트는 절대 출력하지 마세요.";

// 비전 모델이 캡차를 거부/설명하는 경우 흔히 쓰는 표현 — 이런 응답은 우연히
// 영숫자 6자와 길이가 맞아떨어져도 무조건 무효 처리한다.
const REFUSAL_PATTERNS = [
  /unknown/i,
  /캡차|captcha|보안문자|자동입력\s*방지/i,
  /죄송|미안|sorry|cannot|can't|unable/i,
  /이미지|image/i,
  /설명|explain/i,
];
function isRefusal(raw: string): boolean {
  const trimmed = raw.trim();
  if (trimmed.length > 12) return true; // 정상 응답은 짧다 — 장문은 항상 설명/거부문
  return REFUSAL_PATTERNS.some((re) => re.test(trimmed));
}

// ---------------------------------------------------------------------------
// 에러 클래스
// ---------------------------------------------------------------------------
export class DriverLicenseError extends Error {
  constructor(message: string, public readonly code: string) {
    super(message);
    this.name = "DriverLicenseError";
  }
}

// ---------------------------------------------------------------------------
// 파라미터 / 결과 타입
// ---------------------------------------------------------------------------
export interface DriverLicenseParams {
  name: string;          // 성명 (e.g. "강희승")
  rrnFront: string;      // 주민번호 앞 6자리 (e.g. "760201")
  rrnBack: string;       // 주민번호 뒷 7자리 (e.g. "1038038")
  licenseNumber: string; // 운전면허번호 (e.g. "11-05-06204941")
  serialNumber: string;  // 암호일련번호  (e.g. "2GF988")
}

export interface DriverLicenseResult {
  verified: boolean;
  message:  string;
}

// ---------------------------------------------------------------------------
// 캡차 솔버 — 개별 API 호출
// ---------------------------------------------------------------------------

async function solveCaptchaWithGroq(imgBuf: Buffer): Promise<string> {
  const apiKey = process.env.GROQ_API_KEY;
  if (!apiKey) return "";
  const b64 = imgBuf.toString("base64");
  const resp = await fetch(GROQ_URL, {
    method: "POST",
    headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      model: "meta-llama/llama-4-scout-17b-16e-instruct",
      messages: [{ role: "user", content: [
        { type: "image_url", image_url: { url: `data:image/png;base64,${b64}` } },
        { type: "text", text: CAPTCHA_PROMPT },
      ]}],
      max_tokens: 20, temperature: 0.0,
    }),
    signal: AbortSignal.timeout(12_000),
  });
  if (!resp.ok) { logger.warn({ status: resp.status }, "Groq 캡차 실패"); return ""; }
  const data = (await resp.json()) as { choices: Array<{ message: { content: string } }> };
  return (data.choices[0]?.message?.content ?? "").trim();
}

async function solveCaptchaWithGemini(imgBuf: Buffer): Promise<string> {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) return "";
  const b64 = imgBuf.toString("base64");
  const resp = await fetch(`${GEMINI_URL}?key=${apiKey}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      contents: [{ parts: [
        { inline_data: { mime_type: "image/png", data: b64 } },
        { text: CAPTCHA_PROMPT },
      ]}],
      generationConfig: { maxOutputTokens: 20, temperature: 0.0 },
    }),
    signal: AbortSignal.timeout(12_000),
  });
  if (!resp.ok) { logger.warn({ status: resp.status }, "Gemini 캡차 실패"); return ""; }
  const data = (await resp.json()) as {
    candidates: Array<{ content: { parts: Array<{ text?: string }> } }>;
  };
  return (data.candidates?.[0]?.content?.parts?.[0]?.text ?? "").trim();
}

async function solveCaptchaWithCloudflare(imgBuf: Buffer): Promise<string> {
  const apiToken = process.env.CLOUDFLARE_API_TOKEN;
  if (!apiToken) return "";
  const b64 = imgBuf.toString("base64");
  const url = cfAiUrl("@cf/meta/llama-3.2-11b-vision-instruct");
  const resp = await fetch(url, {
    method: "POST",
    headers: { Authorization: `Bearer ${apiToken}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      messages: [{ role: "user", content: [
        { type: "image_url", image_url: { url: `data:image/png;base64,${b64}` } },
        { type: "text", text: CAPTCHA_PROMPT },
      ]}],
      max_tokens: 20,
    }),
    signal: AbortSignal.timeout(12_000),
  });
  if (!resp.ok) { logger.warn({ status: resp.status }, "Cloudflare AI 캡차 실패"); return ""; }
  const data = (await resp.json()) as {
    result?: { response?: string };
    choices?: Array<{ message: { content: string } }>;
  };
  return (data.result?.response ?? data.choices?.[0]?.message?.content ?? "").trim();
}

async function solveCaptchaWithOpenAI(imgBuf: Buffer): Promise<string> {
  const apiKey = process.env.OPENAI_API_KEY;
  if (!apiKey) return "";
  const b64 = imgBuf.toString("base64");
  const resp = await fetch(OPENAI_URL, {
    method: "POST",
    headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      model: "gpt-4o-mini",
      messages: [{ role: "user", content: [
        { type: "image_url", image_url: { url: `data:image/png;base64,${b64}` } },
        { type: "text", text: CAPTCHA_PROMPT },
      ]}],
      max_tokens: 20, temperature: 0.0,
    }),
    signal: AbortSignal.timeout(12_000),
  });
  if (!resp.ok) { logger.warn({ status: resp.status }, "OpenAI 캡차 실패"); return ""; }
  const data = (await resp.json()) as { choices: Array<{ message: { content: string } }> };
  return (data.choices[0]?.message?.content ?? "").trim();
}

async function solveCaptchaWithGithub(imgBuf: Buffer): Promise<string> {
  const token = process.env.GITHUB_TOKEN;
  if (!token) return "";
  const b64 = imgBuf.toString("base64");
  const resp = await fetch(GITHUB_URL, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
      Accept: "application/vnd.github+json",
      "X-GitHub-Api-Version": "2026-03-10",
    },
    body: JSON.stringify({
      model: "openai/gpt-4o",
      messages: [{ role: "user", content: [
        { type: "image_url", image_url: { url: `data:image/png;base64,${b64}` } },
        { type: "text", text: CAPTCHA_PROMPT },
      ]}],
      max_tokens: 20, temperature: 0.0,
    }),
    signal: AbortSignal.timeout(12_000),
  });
  if (!resp.ok) { logger.warn({ status: resp.status }, "GitHub Models 캡차 실패"); return ""; }
  const data = (await resp.json()) as { choices: Array<{ message: { content: string } }> };
  return (data.choices[0]?.message?.content ?? "").trim();
}

async function solveCaptchaWithCerebras(imgBuf: Buffer): Promise<string> {
  const apiKey = process.env.CEREBRAS_API_KEY;
  if (!apiKey) return "";
  const b64 = imgBuf.toString("base64");
  const resp = await fetch(CEREBRAS_URL, {
    method: "POST",
    headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      // gemma-4-31b는 현재 Cerebras에서 이미지 입력을 지원하는 유일한 모델
      // (llama-4-scout 등 가속 모델은 텍스트 전용).
      model: "gemma-4-31b",
      messages: [{ role: "user", content: [
        { type: "image_url", image_url: { url: `data:image/png;base64,${b64}` } },
        { type: "text", text: CAPTCHA_PROMPT },
      ]}],
      max_tokens: 20, temperature: 0.0,
    }),
    signal: AbortSignal.timeout(12_000),
  });
  if (!resp.ok) { logger.warn({ status: resp.status }, "Cerebras 캡차 실패"); return ""; }
  const data = (await resp.json()) as { choices: Array<{ message: { content: string } }> };
  return (data.choices[0]?.message?.content ?? "").trim();
}

/**
 * 정확도 + 속도 순으로 정렬된 솔버 체인을 순차 시도한다.
 * 유효한 응답(영숫자 4자 이상)을 반환하는 첫 솔버의 답을 즉시 채택하고 중단한다.
 * (병렬 합의 방식은 소수 오답 솔버가 다수결에 끼어들 위험이 있어 순차 방식으로 전환)
 *
 * 순서 근거:
 *   1. groq      — llama-4-scout, 실측상 가장 빠르고 항상 유효 응답 반환
 *   2. github    — gpt-4o (GitHub Models, 무료), 정확도 높음
 *   3. cerebras  — gemma-4-31b, 매우 빠른 추론 속도 (프리뷰)
 *   4. gemini    — gemini-2.5-flash, 정확도 양호하나 rate limit(429) 잦음
 *   5. openai    — gpt-4o-mini, 정확도 높으나 rate limit(429) 잦음
 *   6. cloudflare — llama-3.2-11b-vision, 최후 폴백
 */
const CAPTCHA_SOLVER_CHAIN: Array<{ name: string; solve: (buf: Buffer) => Promise<string> }> = [
  { name: "groq",       solve: solveCaptchaWithGroq },
  { name: "github",     solve: solveCaptchaWithGithub },
  { name: "cerebras",   solve: solveCaptchaWithCerebras },
  { name: "gemini",     solve: solveCaptchaWithGemini },
  { name: "openai",     solve: solveCaptchaWithOpenAI },
  { name: "cloudflare", solve: solveCaptchaWithCloudflare },
];

// safedriving 캡차는 항상 영문 대소문자+숫자 6자리 (사이트 검증 메시지로 확인됨).
const CAPTCHA_LENGTH = 6;

// 세션(프로세스) 단위 circuit-breaker: 429/401 등으로 연속 실패한 솔버는
// 이후 시도에서 건너뛰어 지연을 없앤다. 캡차 시도마다 재생성되는 solveCaptchaMulti
// 호출 사이에도 유지되도록 모듈 스코프에 둔다.
const CIRCUIT_BREAKER_THRESHOLD = 2;
const circuitBreakerFailCount = new Map<string, number>();
function isCircuitOpen(name: string): boolean {
  return (circuitBreakerFailCount.get(name) ?? 0) >= CIRCUIT_BREAKER_THRESHOLD;
}
function recordSolverOutcome(name: string, ok: boolean): void {
  if (ok) {
    circuitBreakerFailCount.set(name, 0);
    return;
  }
  circuitBreakerFailCount.set(name, (circuitBreakerFailCount.get(name) ?? 0) + 1);
}

// 진단용: 캡차 이미지를 디스크에 저장해 실제 솔버 응답과 육안으로 대조할 수 있게 한다.
const CAPTCHA_DEBUG_DIR = process.env.CAPTCHA_DEBUG_DIR;
let captchaDebugCounter = 0;
function saveDebugCaptchaImage(imgBuf: Buffer): void {
  if (!CAPTCHA_DEBUG_DIR) return;
  try {
    captchaDebugCounter += 1;
    const path = join(CAPTCHA_DEBUG_DIR, `captcha_${Date.now()}_${captchaDebugCounter}.png`);
    writeFileSync(path, imgBuf);
    logger.info({ path }, "캡차 이미지 디버그 저장");
  } catch (err) {
    logger.warn({ err: err instanceof Error ? err.message : String(err) }, "캡차 이미지 디버그 저장 실패");
  }
}

async function solveCaptchaMulti(imgBuf: Buffer): Promise<string> {
  saveDebugCaptchaImage(imgBuf);
  let fallback: { solver: string; text: string } | null = null;
  for (const solver of CAPTCHA_SOLVER_CHAIN) {
    if (isCircuitOpen(solver.name)) {
      logger.debug({ solver: solver.name }, "캡차 솔버 회로 차단 — 건너뜀");
      continue;
    }
    let raw = "";
    try {
      raw = await solver.solve(imgBuf);
    } catch (err) {
      recordSolverOutcome(solver.name, false);
      logger.warn(
        { solver: solver.name, err: err instanceof Error ? err.message : String(err) },
        "캡차 솔버 예외 — 다음 솔버로 진행",
      );
      continue;
    }
    if (!raw) {
      recordSolverOutcome(solver.name, false);
      continue;
    }
    if (isRefusal(raw)) {
      recordSolverOutcome(solver.name, true); // API 자체는 정상 응답 — 회로 차단 대상 아님
      logger.info({ solver: solver.name, raw }, "캡차 솔버 거부/설명 응답 — 무효 처리");
      continue;
    }
    recordSolverOutcome(solver.name, true);
    const clean = raw.replace(/[^a-zA-Z0-9]/g, "").trim();
    logger.info({ solver: solver.name, raw, clean }, "캡차 솔버 응답");
    // safedriving 캡차는 정확히 6자리 — 6자리 응답을 최우선으로 즉시 채택.
    if (clean.length === CAPTCHA_LENGTH) {
      logger.info({ winner: solver.name, text: clean }, "캡차 솔버 채택 (순차, 정확한 길이)");
      return clean;
    }
    // 길이가 다른(오검출 가능성 높은) 응답은 최후 폴백용으로만 보관하고 다음 솔버 계속 시도.
    if (clean.length >= 4 && !fallback) fallback = { solver: solver.name, text: clean };
  }
  if (fallback) {
    logger.warn(fallback, "정확히 6자리인 응답 없음 — 최후 폴백 채택");
    return fallback.text;
  }
  throw new DriverLicenseError("모든 캡차 API 유효 응답 없음", "CAPTCHA_FAILED");
}

// ---------------------------------------------------------------------------
// 캡차 이미지 캡처 — safedriving 전용 우선 + 범용 폴백
// ---------------------------------------------------------------------------
async function screenshotCaptcha(page: Page): Promise<Buffer> {
  // ── 1순위: safedriving.or.kr 캡차 이미지 직접 선택자 ─────────────────
  const PRIMARY_SELECTORS = [
    // safedriving 관찰된 패턴
    "#captchaImg",
    "img[id*='captcha']",
    "img[id*='Captcha']",
    "img[id*='CAPTCHA']",
    "img[name*='captcha']",
    "img[name*='Captcha']",
    "img[alt*='보안문자']",
    "img[alt*='CAPTCHA']",
    "img[alt*='captcha']",
    ".captcha_img img",
    ".captchaImg img",
    "#captchaDiv img",
    "div[class*='captcha'] img",
    "div[id*='captcha'] img",
    "td[class*='captcha'] img",
    ".captcha > img",
  ];

  for (const sel of PRIMARY_SELECTORS) {
    try {
      const el = page.locator(sel).first();
      const box = await el.boundingBox({ timeout: 800 }).catch(() => null);
      if (!box || box.width < 20 || box.height < 10) continue;
      const buf = await el.screenshot({ timeout: 800 });
      if (buf.length > 300) {
        logger.info({ sel, w: box.width, h: box.height }, "캡차 이미지 캡처 성공 (primary)");
        return buf;
      }
    } catch { /* 다음 */ }
  }

  // ── 2순위: src URL에 captcha 포함된 img ───────────────────────────────
  try {
    const imgs = await page.locator("img").all();
    for (const img of imgs) {
      const src = await img.getAttribute("src").catch(() => "");
      if (!src) continue;
      const lower = src.toLowerCase();
      if (lower.includes("captcha") || lower.includes("verif") || lower.includes("secur")) {
        const box = await img.boundingBox({ timeout: 800 }).catch(() => null);
        if (!box || box.width < 20 || box.height < 10) continue;
        const buf = await img.screenshot({ timeout: 800 });
        if (buf.length > 300) {
          logger.info({ src, w: box.width, h: box.height }, "캡차 이미지 캡처 성공 (src match)");
          return buf;
        }
      }
    }
  } catch { /* 무시 */ }

  // ── 3순위: 범용 — 캡차 입력창 인근 img ──────────────────────────────
  try {
    const captchaInput = page.locator("[placeholder='문자를 입력해주세요']").first();
    if (await captchaInput.isVisible().catch(() => false)) {
      // 입력창 주변 컨테이너에서 img 찾기 (부모 3단계 탐색)
      const parentImg = page.locator(
        "[placeholder='문자를 입력해주세요'] ~ img, " +
        "td:has([placeholder='문자를 입력해주세요']) img, " +
        "tr:has([placeholder='문자를 입력해주세요']) img, " +
        "div:has([placeholder='문자를 입력해주세요']) img",
      ).first();
      const box = await parentImg.boundingBox({ timeout: 800 }).catch(() => null);
      if (box && box.width > 20) {
        const buf = await parentImg.screenshot({ timeout: 800 });
        if (buf.length > 300) {
          logger.info({ w: box.width, h: box.height }, "캡차 이미지 캡처 성공 (neighbor img)");
          return buf;
        }
      }
    }
  } catch { /* 무시 */ }

  // ── 폴백: 전체 페이지 스크린샷 ───────────────────────────────────────
  logger.warn("캡차 이미지 원소 미발견 — 전체 페이지 스크린샷 사용 (AI 정확도 저하 우려)");
  return page.screenshot({ fullPage: false });
}

// ---------------------------------------------------------------------------
// 안내/오류 팝업 모달 닫기 — data-bs-backdrop="static" 모달은 배경 클릭으로
// 닫히지 않고 하위 버튼 클릭도 가로채므로, "다음" 버튼 클릭 전에 확인해야 함
// ---------------------------------------------------------------------------
async function dismissAnyModal(page: Page): Promise<boolean> {
  const modal = page.locator(".modal.show, [role='dialog'][aria-modal='true']").first();
  const visible = await modal.isVisible().catch(() => false);
  if (!visible) return false;

  const modalText = await modal.innerText().catch(() => "");
  logger.warn({ modalText: modalText.slice(0, 200) }, "팝업 모달 감지 — 닫기 시도");

  // "확인"을 누르면 외부 사이트(교통민원24 등)로 이동해버리는 안내성 모달이 있으므로
  // "취소"/"닫기"를 최우선으로 시도해 현재 페이지에 머무르게 한다. "확인"은 다른
  // 종류의 모달(취소/닫기가 없는 단순 alert)을 위한 최후 폴백으로만 사용한다.
  const candidates = [
    modal.locator("button:has-text('취소')"),
    modal.locator("button:has-text('닫기')"),
    modal.locator("button[data-bs-dismiss='modal']"),
    modal.locator(".btn-close"),
    modal.locator("button:has-text('동의')"),
    modal.locator("button:has-text('확인')"),
    modal.locator("button"),
  ];
  for (const btn of candidates) {
    try {
      const first = btn.first();
      if (await first.isVisible({ timeout: 500 }).catch(() => false)) {
        await first.click({ timeout: 2_000 });
        await page.waitForTimeout(300);
        const stillVisible = await modal.isVisible().catch(() => false);
        if (!stillVisible) {
          logger.info("팝업 모달 닫기 완료");
          return true;
        }
      }
    } catch { /* 다음 후보 */ }
  }
  logger.warn("팝업 모달 닫기 실패 — 닫기 버튼 미발견");
  return false;
}

// ---------------------------------------------------------------------------
// 공동인증서 P12 파일 → 임시 파일 경로
// ---------------------------------------------------------------------------
function writeCertTempFile(): string {
  const b64 = process.env.CERT_P12_B64;
  if (!b64) throw new DriverLicenseError("CERT_P12_B64 환경변수 미설정", "CERT_MISSING");
  const buf = Buffer.from(b64, "base64");
  const tmpPath = join(tmpdir(), `drv_cert_${Date.now()}.p12`);
  writeFileSync(tmpPath, buf);
  logger.info({ tmpPath, bytes: buf.length }, "공동인증서 P12 임시 파일 생성");
  return tmpPath;
}

// ---------------------------------------------------------------------------
// 이벤트 기반 대기 헬퍼
// ---------------------------------------------------------------------------

const ANYSIGN_MODAL_CHECK_FN = () => {
  const ok  = document.querySelector<HTMLElement>("#xwup_OkButton");
  const mem = document.querySelector<HTMLElement>("#xwup_media_memorystorage");
  if (!ok || !mem) return false;
  const s1 = window.getComputedStyle(ok);
  const s2 = window.getComputedStyle(mem);
  return (
    s1.display !== "none" && s1.visibility !== "hidden" && ok.offsetParent !== null &&
    s2.display !== "none" && s2.visibility !== "hidden" && mem.offsetParent !== null
  );
};

/**
 * ANYSIGN 모달 양쪽 버튼이 모두 visible 될 때까지 대기 (polling 300ms).
 *
 * 실측 결과 SDK(AnySignProp) 로드가 끝난 뒤 "공동인증서" 링크를 한 번 클릭해도
 * ANYSIGN 모달이 뜨지 않는 경우가 있다 (sign() 핸들러 내부 초기화가 최초 클릭
 * 시점에 완전히 안정화되지 않은 것으로 보임). 이 경우 동일 링크를 한 번 더
 * 클릭하면 모달이 정상적으로 뜬다 (기존 세션에서 확인됨). 재클릭 자체는
 * idempotent 하므로(모달을 다시 열 뿐) 첫 대기 시간을 길게 줄 필요가 없다 —
 * 실측 결과 재클릭 후 모달 등장까지는 ~7~9초면 충분하므로, 첫 대기를 16초 →
 * 5초로 단축해 재클릭을 더 빨리 시도한다 (전체 소요시간 ~23초 → ~12초로 단축).
 * SDK 로드 대기(waitForAnySignSDK)로 "AnySignProp is not defined" 예외는 막되,
 * 그 이후에도 필요하면 재클릭을 1회 시도한다.
 */
async function waitForAnysignModal(page: Page): Promise<void> {
  try {
    await page.waitForFunction(ANYSIGN_MODAL_CHECK_FN, undefined, {
      timeout: 5_000,
      polling: 200,
    });
    return;
  } catch {
    logger.warn("ANYSIGN 모달 5초 내 미출현 — 공동인증서 링크 재클릭 시도");
  }

  await page
    .getByRole("link", { name: /공동인증서/ })
    .first()
    .click({ timeout: 5_000 })
    .catch((err) => {
      logger.warn({ err }, "공동인증서 링크 재클릭 실패 — 모달 대기 계속 진행");
    });

  await page.waitForFunction(ANYSIGN_MODAL_CHECK_FN, undefined, {
    timeout: 15_000,
    polling: 200,
  });
}

/**
 * ANYSIGN SDK(전역 AnySignProp) 비동기 로드 완료 대기.
 * anySign4PCInterface.js 등은 페이지 진입 후 백그라운드로 로드되며(관측상 ~20초+),
 * 로드 완료 전에 "공동인증서" 링크를 클릭하면 클릭 핸들러(sign())가
 * "AnySignProp is not defined" 예외를 던지며 이후 ANYSIGN 모달이 절대 뜨지 않는다.
 * 반드시 클릭 전에 SDK 로드를 확인해야 한다 (근본 원인 수정).
 */
async function waitForAnySignSDK(page: Page): Promise<void> {
  await page.waitForFunction(
    () => typeof (window as unknown as { AnySignProp?: unknown }).AnySignProp !== "undefined",
    undefined,
    { timeout: 40_000, polling: 300 },
  );
}

/** P12 업로드 후 암호 입력 필드 등장 대기 */
async function waitForPasswordField(page: Page): Promise<void> {
  await page.waitForFunction(
    () => {
      const sub  = document.querySelector<HTMLElement>("#xwup_inputpasswd_tek_input1");
      const main = document.querySelector<HTMLElement>("#xwup_certselect_lite_input1");
      const chk = (el: HTMLElement | null) =>
        el && window.getComputedStyle(el).display !== "none" && el.offsetParent !== null;
      return chk(sub) || chk(main);
    },
    undefined,
    { timeout: 8_000, polling: 200 },
  ).catch(() => { /* 필드 없으면 계속 */ });
}

/** 인증서 서명 완료 후 DL 폼 또는 모달 닫힘 대기 */
async function waitForCertComplete(page: Page): Promise<void> {
  await page.waitForFunction(
    () => {
      // DL 폼이 표시되면 완료
      if (document.querySelector("[placeholder='이름을 입력해주세요']")) return true;
      // OkButton이 사라지면 완료 (모달 닫힘)
      const ok = document.querySelector<HTMLElement>("#xwup_OkButton");
      if (!ok) return true;
      const s = window.getComputedStyle(ok);
      return s.display === "none" || s.visibility === "hidden" || ok.offsetParent === null;
    },
    undefined,
    { timeout: 20_000, polling: 300 },
  ).catch(() => { /* 타임아웃 → 계속 진행 */ });
}

// ---------------------------------------------------------------------------
// 메인 자동화 함수
// ---------------------------------------------------------------------------
export async function verifyDriverLicense(
  params: DriverLicenseParams,
  onStep: (step: string) => void,
  sessionId: string,
): Promise<DriverLicenseResult> {
  const step = (s: string) => {
    logger.info({ sessionId, step: s }, "운전면허증 자동화");
    onStep(s);
  };

  const certPassword = process.env.CERT_PASS;
  if (!certPassword) throw new DriverLicenseError("CERT_PASS 환경변수 미설정", "CERT_MISSING");
  let certTmpPath: string | null = null;

  const { page, context } = await browserPool.newPage(
    undefined,
    undefined,
    {},
    false,
  );

  startCapture(sessionId, page);

  try {
    // ── 0. P12 인증서 임시 파일 준비 ───────────────────────────────────
    certTmpPath = writeCertTempFile();

    // ── 1. 진위확인 메인 페이지 접속 ────────────────────────────────────
    step("safedriving.or.kr 접속 중");
    await page.goto(MAIN_URL, { timeout: NAV_TIMEOUT, waitUntil: "domcontentloaded" });

    try {
      await page.waitForURL(/anyidAuthLogin/, { timeout: 15_000 });
    } catch { /* 이미 anyid 페이지이거나 직접 폼 */ }
    logger.info({ url: page.url() }, "인증 페이지 도달");

    // ── 2. 이름 + 주민번호 입력 ─────────────────────────────────────────
    step("이름 / 주민번호 입력 중");
    const nameInput = page.getByRole("textbox", { name: /이름\s*입력/ }).first();
    await nameInput.waitFor({ state: "visible", timeout: DOM_TIMEOUT });
    await nameInput.fill(params.name);

    await page.getByRole("textbox", { name: /주민등록번호.*앞/ }).first().fill(params.rrnFront);
    await page.getByRole("textbox", { name: /주민등록번호.*뒷/ }).first().fill(params.rrnBack);

    // ── 3. ANYSIGN SDK 로드 대기 → 공동인증서 링크 클릭 + 모달 안정화 대기 ──
    // 근본 원인: anySign4PCInterface.js(전역 AnySignProp 정의)는 페이지 진입 후
    // 백그라운드로 비동기 로드되며(관측상 ~20초+ 소요, 네트워크 상태에 따라 변동).
    // 로드 완료 전에 링크를 클릭하면 클릭 핸들러(sign())가 참조하는 AnySignProp이
    // 아직 존재하지 않아 "AnySignProp is not defined" 예외가 발생하고, 이후
    // ANYSIGN 모달이 절대 뜨지 않는다. 따라서 클릭 전 SDK 로드 완료를 명시적으로
    // 확인한다 (이전의 "15초 후 무조건 재클릭" 타이머는 근본 원인을 해결하지 못하고
    // 15초 시점에도 SDK가 아직 로드 전일 수 있어 제거함).
    step("공동인증서 방식 선택 중");
    try {
      await waitForAnySignSDK(page);
    } catch {
      logger.warn("ANYSIGN SDK(AnySignProp) 로드 대기 타임아웃 — 클릭 강행");
    }
    await page.getByRole("link", { name: /공동인증서/ }).first().click({ timeout: 5_000 });

    try {
      const t0 = Date.now();
      await waitForAnysignModal(page);
      logger.info({ ms: Date.now() - t0 }, "ANYSIGN 모달 안정화 완료");
    } catch {
      throw new DriverLicenseError("ANYSIGN 공동인증서 모달 안정화 실패 (25초 초과)", "CERT_DIALOG_FAILED");
    }

    // ── 4. memorystorage 선택 + P12 파일 업로드 ─────────────────────────
    step("인증서 업로드 중");
    await page.locator("#xwup_media_memorystorage").click({ timeout: 5_000 });

    // input[type='file'] 등장 대기
    await page.waitForFunction(
      "document.querySelectorAll(\"input[type='file']\").length > 0",
      undefined,
      { timeout: 8_000 },
    ).catch(() => {});

    const fileCount = await page.locator("input[type='file']").count();
    if (fileCount === 0) throw new DriverLicenseError("P12 파일 input 미발견", "CERT_UPLOAD_FAILED");
    await page.locator("input[type='file']").first().setInputFiles(certTmpPath!);
    logger.info("P12 setInputFiles 완료");

    // 암호 입력 필드 등장 대기 (이벤트 기반 — 이전 고정 2s sleep 대체)
    await waitForPasswordField(page);

    // ── 5. 서브레이어 P12 암호 입력 ────────────────────────────────────
    step("인증서 암호 입력 중");
    const subPwInput = page.locator("#xwup_inputpasswd_tek_input1");
    if (await subPwInput.isVisible().catch(() => false)) {
      await subPwInput.click({ timeout: 3_000 }).catch(() => {});
      // pressSequentially: TEK 가상키보드 이벤트 트리거 필수 (fill()은 우회됨)
      await subPwInput.pressSequentially(certPassword, { delay: 40 });
      logger.info("서브레이어 P12 암호 입력 완료 (TEK)");
    } else {
      logger.warn("xwup_inputpasswd_tek_input1 미발견 — 서브레이어 없이 계속");
    }

    // 서브레이어 확인 (xwup_ok)
    if (await page.locator("#xwup_ok").isVisible().catch(() => false)) {
      await page.locator("#xwup_ok").click({ timeout: 5_000 });
      logger.info("서브레이어 xwup_ok 클릭");
      // xwup_ok 후 DL 폼 또는 모달 닫힘 이벤트 기반 대기 (이전 고정 2.5s 대체)
      await waitForCertComplete(page);
    }

    // ── 6. 메인 인증서 목록 암호 입력 + OkButton ────────────────────────
    const mainPwInput = page.locator("#xwup_certselect_lite_input1");
    if (await mainPwInput.isVisible().catch(() => false)) {
      await mainPwInput.fill(certPassword);
      logger.info("메인 인증서 암호 입력 완료");
    }

    const okBtn = page.locator("#xwup_OkButton");
    if (await okBtn.isVisible().catch(() => false)) {
      await okBtn.click({ force: true, timeout: 12_000 });
      logger.info("xwup_OkButton 클릭 — 전자서명 요청");
      // OkButton 클릭 후 DL 폼 등장 대기 (이전 고정 2s 대체)
      await waitForCertComplete(page);
    } else {
      logger.info("xwup_OkButton 불필요 — xwup_ok 후 자동 서명 완료");
    }

    // ── 7. xTsign_sign_ok (전자서명 확인 팝업 — 나타나는 경우만) ─────────
    for (let i = 0; i < 4; i++) {
      if (await page.locator("#xTsign_sign_ok").isVisible().catch(() => false)) {
        await page.locator("#xTsign_sign_ok").click({ timeout: 5_000 });
        logger.info("xTsign_sign_ok 클릭");
        await page.waitForFunction(
          () => {
            const btn = document.querySelector<HTMLElement>("#xTsign_sign_ok");
            return !btn || window.getComputedStyle(btn).display === "none";
          },
          undefined,
          { timeout: 5_000, polling: 300 },
        ).catch(() => {});
        break;
      }
      await page.waitForTimeout(500);
    }

    // ── 8. 운전면허 진위확인 폼 입력 ──────────────────────────────────
    step("운전면허 정보 입력 중");

    // 공지 팝업 / 점검 모달 처리
    await page.locator("button:has-text('팝업닫기'), button:has-text('닫기'), [id*='closeBtn']")
      .first().click({ timeout: 2_000 }).catch(() => {});
    await page.locator("button:has-text('취소')").first().click({ timeout: 2_000 }).catch(() => {});

    // DL 폼 이름 필드가 보일 때까지 대기
    const dlNameInput = page.locator("[placeholder='이름을 입력해주세요']").first();
    await dlNameInput.waitFor({ state: "visible", timeout: DOM_TIMEOUT });

    const fillDlForm = async (): Promise<void> => {
      await dlNameInput.fill(params.name);
      await page.locator("[placeholder='생년월일을 입력해주세요']").first().fill(params.rrnFront);
      await page.locator("[placeholder='운전면허번호를 입력해주세요']").first().fill(params.licenseNumber);
      await page.locator("[placeholder='암호일련번호를 입력해주세요']").first().fill(params.serialNumber);
      logger.info("운전면허 정보 입력 완료");
    };
    await fillDlForm();

    // ── 9. 캡차 해결 루프 (병렬 4-API) ──────────────────────────────────
    step("캡차 해결 중");

    const refreshCaptcha = async (): Promise<void> => {
      try {
        await page.locator(
          "img[onclick*='captcha'], img[onclick*='Captcha'], " +
          "[onclick*='captcha']:not(input):not(select), " +
          "a[href*='captcha'], button:has-text('새로고침'), " +
          "img[alt*='새로고침'], img[alt*='refresh'], img[title*='새로고침']",
        ).first().click({ timeout: 2_000 });
        await page.waitForTimeout(500);
        logger.info("캡차 새로고침");
      } catch { /* 버튼 없으면 무시 */ }
    };

    const captchaTextInput = page.locator("[placeholder='문자를 입력해주세요']").first();
    await captchaTextInput.waitFor({ state: "visible", timeout: DOM_TIMEOUT });

    for (let attempt = 1; attempt <= MAX_CAPTCHA_TRIES; attempt++) {
      step(`캡차 해결 중 (${attempt}/${MAX_CAPTCHA_TRIES})`);

      // 캡차 촬영 전 잔여 안내 팝업(시스템 점검 공지 등) 제거.
      // 이 팝업이 캡차 이미지와 같은 화면 영역에 남아있으면 element.screenshot()이
      // 캡차 대신 팝업 텍스트를 캡처해버려 AI 솔버가 애초에 캡차를 볼 수 없게 됨
      // (실측으로 확인된 근본 원인 — 단순 OCR 정확도 문제가 아니었음).
      await dismissAnyModal(page);

      // 캡차 이미지 캡처
      const captchaImg = await screenshotCaptcha(page);

      // 4개 API 병렬 요청
      let captchaText = "";
      try {
        captchaText = await solveCaptchaMulti(captchaImg);
      } catch (e) {
        logger.warn({ err: String(e) }, "캡차 솔버 전체 실패 — 재촬영 후 재시도");
        await refreshCaptcha();
        continue;
      }

      if (!captchaText || captchaText.length < 4) {
        logger.warn({ captchaText }, "캡차 응답 너무 짧음 — 재시도");
        await refreshCaptcha();
        continue;
      }

      logger.info({ attempt, captchaText }, "캡차 입력 시도");
      await captchaTextInput.fill("");
      await captchaTextInput.fill(captchaText);

      // 다음 버튼 클릭 (텍스트: "다음" 또는 "다음 >")
      // data-bs-backdrop="static" 안내/오류 모달(면허증 진위여부 서비스 일시 중단 안내)이
      // 떠 있으면 클릭이 가로채이므로 먼저 확인 후 닫고 진행. 이 모달은 "취소"/"닫기" 클릭 시
      // fnPopupClose()로 팝업만 숨기고 페이지에는 영향이 없음(확인 정상 확인됨) — 실제 재시도가
      // 필요한 원인은 모달이 아니라 캡차 오답 시 서버가 폼을 초기화된 상태로 재표시하는 것.
      await dismissAnyModal(page);
      const nextBtn = page.getByRole("button", { name: /다음/ }).first();
      try {
        await nextBtn.click({ timeout: 8_000 });
      } catch (e) {
        logger.warn({ err: String(e) }, "다음 버튼 클릭 실패 — 모달 재확인 후 재시도");
        const dismissed = await dismissAnyModal(page);
        if (!dismissed) throw e;
        await nextBtn.click();
      }

      // 결과 또는 캡차 오류 대기
      await page.waitForFunction(
        () => {
          const t = (document.body as HTMLElement).innerText;
          return (
            t.includes("일치합니다") || t.includes("일치하지 않습니다") ||
            t.includes("보안문자") || t.includes("문자가 일치") ||
            t.includes("암호일련번호를 입력해주세요")
          );
        },
        undefined,
        { timeout: 12_000 },
      ).catch(() => {});

      // 결과 페이지로 네비게이션하는 도중(페이지 이동으로 실행 컨텍스트가 파괴되는 순간)에
      // 읽으면 bodyText가 빈 문자열로 나올 수 있음 — 즉시 "예상치 못한 상태"로 단정하지
      // 말고 페이지 로드 완료를 기다린 뒤 최대 몇 차례 재확인한다(성공 판정 페이지를 놓치는
      // 것을 방지).
      let bodyText = "";
      for (let i = 0; i < 4; i++) {
        await page.waitForLoadState("domcontentloaded", { timeout: 5_000 }).catch(() => {});
        bodyText = await page.evaluate("document.body.innerText").catch(() => "") as string;
        if (bodyText.trim()) break;
        await page.waitForTimeout(1_500);
      }
      logger.info({ bodyText: bodyText.slice(0, 200) }, "캡차 제출 후 페이지 상태");

      // 캡차 오류 → 재시도 (명시적 오류 문구)
      // "자동입력 방지 문자가 일치하지 않습니다"처럼 캡차 거부 문구에도 "일치하지 않습니다"가
      // 포함되므로, 면허정보 일치/불일치 판정보다 반드시 먼저 확인해야 함(순서 중요).
      if (
        bodyText.includes("자동입력 방지") ||
        bodyText.includes("보안문자") ||
        bodyText.includes("문자를 다시") ||
        bodyText.includes("CAPTCHA") ||
        bodyText.includes("다시 입력")
      ) {
        logger.warn({ attempt, captchaText }, "캡차 거부 — 재시도");
        await page.locator("button:has-text('확인')").first().click({ timeout: 2_000 }).catch(() => {});
        await refreshCaptcha();
        continue;
      }
      // 성공
      if (
        bodyText.includes("일치합니다") ||
        bodyText.includes("정상적으로 등록") ||
        bodyText.includes("면허정보와 일치")
      ) {
        return { verified: true, message: "운전면허 정보가 일치합니다." };
      }
      // 불일치
      if (
        bodyText.includes("일치하지 않습니다") ||
        bodyText.includes("등록된 면허") ||
        bodyText.includes("조회되지 않습니다")
      ) {
        return { verified: false, message: bodyText.slice(0, 120).trim() };
      }

      // 캡차 오답 시 서버가 별도 오류 문구 없이 입력 폼을 초기화된 상태로 재표시하는 경우가
      // 있음 — 이름 입력란이 다시 보이면 캡차가 거부된 것으로 간주하고 폼을 재입력 후 재시도
      const formWasReset = await dlNameInput.isVisible({ timeout: 1_000 }).catch(() => false);
      if (formWasReset) {
        logger.warn({ attempt, captchaText }, "캡차 거부로 폼 초기화 감지 — 재입력 후 재시도");
        await fillDlForm();
        continue;
      }

      logger.warn({ bodyText: bodyText.slice(0, 300) }, "예상치 못한 페이지 상태 — 중단");
      throw new DriverLicenseError(
        "예상치 못한 페이지 상태로 확인 불가 (캡차/결과 문구 없음)",
        "UNEXPECTED_PAGE_STATE",
      );
    }

    throw new DriverLicenseError("캡차 최대 시도 횟수 초과", "CAPTCHA_FAILED");

  } finally {
    if (certTmpPath && existsSync(certTmpPath)) {
      try { unlinkSync(certTmpPath); } catch { /* ignore */ }
    }
    stopCapture(sessionId, "완료");
    await context.close().catch(() => {});
  }
}
