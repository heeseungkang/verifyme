/**
 * 운전면허증 진위확인 자동화 — 공동인증서(P12) 방식
 *
 * 대상 사이트: https://www.safedriving.or.kr
 * 흐름:
 *   1. 진위확인 페이지 접속 → anyidAuthLogin 리다이렉트
 *   2. 이름 + 주민번호 입력
 *   3. 공동인증서(P12) 업로드 + 암호 입력
 *   4. 운전면허번호 / 생년월일 / 암호일련번호 입력
 *   5. AI OCR 캡차 해결
 *   6. 결과 파싱
 *
 * 환경변수:
 *   CERT_P12_B64     : P12 인증서 Base64 (필수)
 *   CERT_P12_PASSWORD: 인증서 암호 (기본값: no1knows12#$)
 */

import { writeFileSync, unlinkSync, existsSync } from "fs";
import { tmpdir, homedir } from "os";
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
const NAV_TIMEOUT  = 45_000;
const DOM_TIMEOUT  = 20_000;
const MAX_CAPTCHA_TRIES = 10;

const GROQ_URL   = "https://api.groq.com/openai/v1/chat/completions";
const GEMINI_URL = "https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent";
const OPENAI_URL = "https://api.openai.com/v1/chat/completions";

function cfAiUrl(model: string): string {
  const accountId = process.env.CLOUDFLARE_ACCOUNT_ID;
  if (!accountId) throw new DriverLicenseError("CLOUDFLARE_ACCOUNT_ID 미설정", "CAPTCHA_FAILED");
  return `https://api.cloudflare.com/client/v4/accounts/${accountId}/ai/run/${model}`;
}

/** 영숫자 혼합 캡차 — 공백 없이 답하도록 지시 */
const CAPTCHA_PROMPT =
  "이 보안문자(CAPTCHA) 이미지의 문자를 읽어 주세요. 영문 소문자, 대문자, 숫자가 섞일 수 있습니다. 보이는 문자만 공백 없이 그대로 답하고 다른 설명은 하지 마세요.";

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
  rrnFront: string;      // 주민번호 앞 6자리 — 생년월일로도 사용 (e.g. "760201")
  rrnBack: string;       // 주민번호 뒷 7자리 (e.g. "1038038")
  licenseNumber: string; // 운전면허번호 (e.g. "11-05-06204941")
  serialNumber: string;  // 암호일련번호  (e.g. "2GF988")
}

export interface DriverLicenseResult {
  verified: boolean;
  message:  string;
}

// ---------------------------------------------------------------------------
// 캡차 솔버 (영숫자 혼합 — replace 정제는 /[^a-zA-Z0-9]/g)
// ---------------------------------------------------------------------------
type CaptchaSolver = "groq" | "gemini" | "cloudflare" | "openai";

async function solveCaptchaWithGroq(imgBuf: Buffer): Promise<string> {
  const apiKey = process.env.GROQ_API_KEY;
  if (!apiKey) throw new DriverLicenseError("GROQ_API_KEY 미설정", "CAPTCHA_FAILED");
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
      max_tokens: 20, temperature: 0.05,
    }),
  });
  if (!resp.ok) throw new DriverLicenseError(`Groq ${resp.status}`, "CAPTCHA_FAILED");
  const data = (await resp.json()) as { choices: Array<{ message: { content: string } }> };
  return (data.choices[0]?.message?.content ?? "").trim();
}

async function solveCaptchaWithGemini(imgBuf: Buffer): Promise<string> {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) throw new DriverLicenseError("GEMINI_API_KEY 미설정", "CAPTCHA_FAILED");
  const b64 = imgBuf.toString("base64");
  const resp = await fetch(`${GEMINI_URL}?key=${apiKey}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      contents: [{ parts: [
        { inline_data: { mime_type: "image/png", data: b64 } },
        { text: CAPTCHA_PROMPT },
      ]}],
      generationConfig: { maxOutputTokens: 20, temperature: 0.05 },
    }),
  });
  if (!resp.ok) throw new DriverLicenseError(`Gemini ${resp.status}`, "CAPTCHA_FAILED");
  const data = (await resp.json()) as {
    candidates: Array<{ content: { parts: Array<{ text?: string }> } }>;
  };
  return (data.candidates?.[0]?.content?.parts?.[0]?.text ?? "").trim();
}

async function solveCaptchaWithCloudflare(imgBuf: Buffer): Promise<string> {
  const apiToken = process.env.CLOUDFLARE_API_TOKEN;
  if (!apiToken) throw new DriverLicenseError("CLOUDFLARE_API_TOKEN 미설정", "CAPTCHA_FAILED");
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
  });
  if (!resp.ok) throw new DriverLicenseError(`Cloudflare AI ${resp.status}`, "CAPTCHA_FAILED");
  const data = (await resp.json()) as {
    result?: { response?: string };
    choices?: Array<{ message: { content: string } }>;
  };
  const text = data.result?.response ?? data.choices?.[0]?.message?.content ?? "";
  return text.trim();
}

async function solveCaptchaWithOpenAI(imgBuf: Buffer): Promise<string> {
  const apiKey = process.env.OPENAI_API_KEY;
  if (!apiKey) throw new DriverLicenseError("OPENAI_API_KEY 미설정", "CAPTCHA_FAILED");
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
      max_tokens: 20, temperature: 0.05,
    }),
  });
  if (!resp.ok) throw new DriverLicenseError(`OpenAI ${resp.status}`, "CAPTCHA_FAILED");
  const data = (await resp.json()) as { choices: Array<{ message: { content: string } }> };
  return (data.choices[0]?.message?.content ?? "").trim();
}

async function solveCaptcha(imgBuf: Buffer, solver: CaptchaSolver): Promise<string> {
  if (solver === "gemini")     return solveCaptchaWithGemini(imgBuf);
  if (solver === "cloudflare") return solveCaptchaWithCloudflare(imgBuf);
  if (solver === "openai")     return solveCaptchaWithOpenAI(imgBuf);
  return solveCaptchaWithGroq(imgBuf);
}

function nextSolver(s: CaptchaSolver): CaptchaSolver {
  if (s === "groq")       return "cloudflare";
  if (s === "cloudflare") return "gemini";
  if (s === "gemini")     return "openai";
  return "groq";
}

// ---------------------------------------------------------------------------
// 캡차 이미지 촬영 — CAPTCHA img 요소 찾아 스크린샷
// ---------------------------------------------------------------------------
async function screenshotCaptcha(page: Page): Promise<Buffer> {
  // safedriving의 캡차 이미지 선택자 — 여러 가능성 시도
  const SELECTORS = [
    "img[alt*='CAPTCHA']",
    "img[alt*='captcha']",
    "img[alt*='보안문자']",
    "img[src*='captcha']",
    "img[src*='Captcha']",
    ".captcha img",
    "#captchaImg",
    "img[id*='captcha']",
  ];

  for (const sel of SELECTORS) {
    try {
      const el = page.locator(sel).first();
      await el.waitFor({ state: "visible", timeout: 3_000 });
      const buf = await el.screenshot();
      if (buf.length > 500) return buf;
    } catch { /* 다음 선택자 */ }
  }

  // 폴백: 전체 페이지 스크린샷
  logger.warn("CAPTCHA 이미지 선택자 미발견 — 전체 페이지 스크린샷 사용");
  return await page.screenshot({ fullPage: false });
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

  const certPassword = process.env.CERT_P12_PASSWORD ?? "no1knows12#$";
  let certTmpPath: string | null = null;

  // 브라우저 열기
  const { page, context } = await browserPool.newPage(
    undefined, // 프록시 자동 선택
    undefined,
    {},
    false,     // stealth 최소 — safedriving은 reCAPTCHA v3 없음
  );

  startCapture(sessionId, page);

  try {
    // ── 0. P12 인증서 임시 파일 준비 ──────────────────────────────────────
    certTmpPath = writeCertTempFile();

    // ── 1. 진위확인 메인 페이지 접속 → anyidAuthLogin 리다이렉트 대기 ────
    step("safedriving.or.kr 접속 중");
    await page.goto(MAIN_URL, { timeout: NAV_TIMEOUT, waitUntil: "domcontentloaded" });

    // anyidAuthLogin 페이지로 리다이렉트될 때까지 대기 (최대 15초)
    try {
      await page.waitForURL(/anyidAuthLogin/, { timeout: 15_000 });
    } catch {
      // 이미 anyid 페이지이거나 직접 폼이 표시될 수 있음 — 계속 진행
    }
    logger.info({ url: page.url() }, "인증 페이지 도달");

    // ── 2. 이름 + 주민번호 입력 ──────────────────────────────────────────
    step("이름 / 주민번호 입력 중");
    const nameInput = page.getByRole("textbox", { name: /이름\s*입력/ }).first();
    await nameInput.waitFor({ state: "visible", timeout: DOM_TIMEOUT });
    await nameInput.fill(params.name);

    const rrnFrontInput = page.getByRole("textbox", { name: /주민등록번호.*앞/ }).first();
    await rrnFrontInput.waitFor({ state: "visible", timeout: DOM_TIMEOUT });
    await rrnFrontInput.fill(params.rrnFront);

    const rrnBackInput = page.getByRole("textbox", { name: /주민등록번호.*뒷/ }).first();
    await rrnBackInput.waitFor({ state: "visible", timeout: DOM_TIMEOUT });
    await rrnBackInput.fill(params.rrnBack);

    // ── 3. 공동인증서 방식 선택 ──────────────────────────────────────────
    step("공동인증서 방식 선택 중");
    const certLink = page.getByRole("link", { name: /공동인증서/ }).first();
    await certLink.waitFor({ state: "visible", timeout: DOM_TIMEOUT });
    await certLink.click();
    await page.waitForTimeout(1_000);

    // ── 4. 인증서찾기 버튼 클릭 ──────────────────────────────────────────
    step("인증서 업로드 중");
    const findBtn = page.getByRole("button", { name: "인증서찾기" }).first();
    await findBtn.waitFor({ state: "visible", timeout: DOM_TIMEOUT });
    await findBtn.click();
    await page.waitForTimeout(800);

    // ── 5. P12 파일 업로드 ────────────────────────────────────────────────
    // "인증서 열기" 텍스트 요소가 파일 input이거나 라벨일 수 있음.
    // 우선 filechooser 이벤트로 처리, 실패 시 input[type=file] 직접 사용.
    let uploaded = false;

    // 방법 A: filechooser 이벤트 인터셉트
    try {
      const [fileChooser] = await Promise.all([
        page.waitForEvent("filechooser", { timeout: 4_000 }),
        page.getByText("인증서 열기").first().click({ timeout: 3_000 }).catch(() => {}),
      ]);
      await fileChooser.setFiles(certTmpPath!);
      uploaded = true;
      logger.info("인증서: filechooser 방식으로 업로드 완료");
    } catch { /* 다음 방법 */ }

    // 방법 B: input[type=file] 직접 set
    if (!uploaded) {
      try {
        const fileInput = page.locator("input[type='file']").first();
        await fileInput.waitFor({ state: "attached", timeout: 3_000 });
        await fileInput.setInputFiles(certTmpPath!);
        uploaded = true;
        logger.info("인증서: input[type=file] 직접 방식으로 업로드 완료");
      } catch { /* 다음 방법 */ }
    }

    // 방법 C: getByText('인증서 열기').setInputFiles — Playwright 1.x 호환
    if (!uploaded) {
      try {
        await page.getByText("인증서 열기").first().setInputFiles(certTmpPath!);
        uploaded = true;
        logger.info("인증서: getByText setInputFiles 방식으로 업로드 완료");
      } catch { /* 모두 실패 */ }
    }

    if (!uploaded) {
      throw new DriverLicenseError("공동인증서 파일 업로드 실패", "CERT_UPLOAD_FAILED");
    }
    await page.waitForTimeout(500);

    // ── 6. 인증서 암호 입력 + 확인 ──────────────────────────────────────
    step("인증서 암호 입력 중");
    const pwInput = page.getByRole("textbox", { name: /인증서\s*암호/ }).first();
    await pwInput.waitFor({ state: "visible", timeout: DOM_TIMEOUT });
    await pwInput.fill(certPassword);

    await page.getByRole("button", { name: "확인" }).first().click();
    await page.waitForTimeout(1_500);

    // ── 7. 사후 팝업 '취소' 처리 (나타나는 경우만) ───────────────────────
    try {
      const cancelBtn = page.getByRole("button", { name: "취소" }).first();
      await cancelBtn.waitFor({ state: "visible", timeout: 4_000 });
      await cancelBtn.click();
      logger.info("인증 후 취소 팝업 닫음");
      await page.waitForTimeout(800);
    } catch { /* 팝업 없으면 무시 */ }

    // ── 8. 운전면허 진위확인 폼 대기 ─────────────────────────────────────
    step("운전면허 정보 입력 중");
    // 폼에 이름 필드가 나타날 때까지 대기 (인증 완료 후 폼 전환)
    const dlNameInput = page.getByRole("textbox", { name: /이름\s*입력/ }).first();
    await dlNameInput.waitFor({ state: "visible", timeout: DOM_TIMEOUT });
    await dlNameInput.fill(params.name);

    const birthInput = page.getByRole("textbox", { name: /생년월일\s*입력/ }).first();
    await birthInput.waitFor({ state: "visible", timeout: DOM_TIMEOUT });
    await birthInput.fill(params.rrnFront); // 생년월일 = 주민번호 앞 6자리

    const licInput = page.getByRole("textbox", { name: /운전면허번호\s*입력/ }).first();
    await licInput.waitFor({ state: "visible", timeout: DOM_TIMEOUT });
    await licInput.fill(params.licenseNumber);

    const serialInput = page.getByRole("textbox", { name: /암호일련번호\s*입력/ }).first();
    await serialInput.waitFor({ state: "visible", timeout: DOM_TIMEOUT });
    await serialInput.fill(params.serialNumber);

    // ── 9. 캡차 해결 루프 ────────────────────────────────────────────────
    step("캡차 해결 중");
    let captchaSolver: CaptchaSolver = "groq";
    let solverFailCount = 0;

    /** 캡차 이미지 새로고침 버튼 클릭 */
    const refreshCaptcha = async (): Promise<void> => {
      try {
        const btn = page.locator(
          "button:has-text('새로고침'), a:has-text('새로고침'), " +
          "img[alt*='새로고침'], img[alt*='refresh'], [onclick*='captcha']",
        ).first();
        await btn.waitFor({ state: "visible", timeout: 1_500 });
        await btn.click();
        await page.waitForTimeout(600);
        logger.info("캡차 새로고침 완료");
      } catch { /* 버튼 없으면 무시 */ }
    };

    const captchaTextInput = page.getByRole("textbox", {
      name: /자동\s*가입\s*방지.*문자\s*입력|CAPTCHA/i,
    }).first();
    await captchaTextInput.waitFor({ state: "visible", timeout: DOM_TIMEOUT });

    for (let attempt = 1; attempt <= MAX_CAPTCHA_TRIES; attempt++) {
      step(`캡차 해결 중 (${attempt}/${MAX_CAPTCHA_TRIES}, solver: ${captchaSolver})`);

      const captchaImg = await screenshotCaptcha(page);
      let captchaText = "";
      try {
        const raw = await solveCaptcha(captchaImg, captchaSolver);
        // 영숫자만 남김 (공백·특수문자 제거)
        captchaText = raw.replace(/[^a-zA-Z0-9]/g, "").trim();
      } catch (e) {
        logger.warn({ err: String(e) }, "캡차 솔버 예외 — 솔버 전환");
        captchaSolver = nextSolver(captchaSolver);
        solverFailCount = 0;
        continue;
      }

      if (!captchaText || captchaText.length < 4) {
        logger.warn({ captchaText }, "캡차 응답 너무 짧음");
        solverFailCount++;
        if (solverFailCount >= 2) { captchaSolver = nextSolver(captchaSolver); solverFailCount = 0; }
        await refreshCaptcha();
        continue;
      }

      logger.info({ attempt, captchaText, captchaSolver }, "캡차 입력 시도");
      await captchaTextInput.fill("");
      await captchaTextInput.fill(captchaText);

      // 다음 버튼 클릭
      await page.getByRole("button", { name: "다음" }).first().click();

      // 결과 또는 캡차 오류 대기
      await page.waitForFunction(
        () => {
          const t = (document.body as HTMLElement).innerText;
          return (
            t.includes("일치합니다") || t.includes("일치하지 않습니다") ||
            t.includes("정상적으로 등록") || t.includes("진위") ||
            t.includes("보안문자") || t.includes("문자가 일치") ||
            t.includes("오류") || t.includes("취소")
          );
        },
        { timeout: 12_000 },
      ).catch(() => { /* 타임아웃 → bodyText 체크로 진행 */ });

      const bodyText = await page.evaluate("document.body.innerText").catch(() => "") as string;
      logger.info({ bodyText: bodyText.slice(0, 200) }, "캡차 제출 후 페이지 상태");

      // ── 성공 판단 ──────────────────────────────────────────────────────
      if (
        bodyText.includes("일치합니다") ||
        bodyText.includes("정상적으로 등록") ||
        bodyText.includes("면허정보와 일치")
      ) {
        return { verified: true, message: "운전면허 정보가 일치합니다." };
      }
      if (
        bodyText.includes("일치하지 않습니다") ||
        bodyText.includes("등록된 면허") ||
        bodyText.includes("조회되지 않습니다")
      ) {
        return { verified: false, message: bodyText.slice(0, 120).trim() };
      }

      // ── 캡차 재시도 ────────────────────────────────────────────────────
      if (
        bodyText.includes("보안문자") ||
        bodyText.includes("문자를 다시") ||
        bodyText.includes("CAPTCHA")
      ) {
        logger.warn({ attempt, captchaText }, "캡차 거부 — 새로고침 후 재시도");
        solverFailCount++;
        if (solverFailCount >= 2) { captchaSolver = nextSolver(captchaSolver); solverFailCount = 0; }
        await refreshCaptcha();
        await page.waitForTimeout(500);
        continue;
      }

      logger.warn({ bodyText: bodyText.slice(0, 300) }, "예상치 못한 페이지 상태");
      break;
    }

    throw new DriverLicenseError("캡차 최대 시도 횟수 초과", "CAPTCHA_FAILED");

  } finally {
    // 임시 P12 파일 정리
    if (certTmpPath && existsSync(certTmpPath)) {
      try { unlinkSync(certTmpPath); } catch { /* ignore */ }
    }
    stopCapture(sessionId, "완료");
    await context.close().catch(() => {});
  }
}
