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
 *   CERT_P12_B64 : P12 인증서 Base64 (필수)
 *   CERT_PASS    : 인증서 암호 (필수)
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

  const certPassword = process.env.CERT_PASS;
  if (!certPassword) throw new DriverLicenseError("CERT_PASS 환경변수 미설정", "CERT_MISSING");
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

    // ── 3. 공동인증서 링크 클릭 + ANYSIGN 모달 안정화 대기 ──────────────
    // ANYSIGN SDK는 초기화에 ~22초 소요됨. 단일 클릭 후 최대 30초 대기.
    step("공동인증서 방식 선택 중");
    await page.getByRole("link", { name: /공동인증서/ }).first()
      .click({ timeout: 5_000 });

    {
      let modalReady = false;
      for (let t = 0; t <= 30; t += 2) {
        const okVis  = await page.locator("#xwup_OkButton").isVisible().catch(() => false);
        const memVis = await page.locator("#xwup_media_memorystorage").isVisible().catch(() => false);
        if (okVis && memVis) {
          modalReady = true;
          logger.info({ t }, "ANYSIGN 모달 안정화 완료");
          break;
        }
        // t=16s: 링크가 아직 보이면 재클릭 1회 (첫 클릭이 무시된 경우)
        if (t === 16) {
          const link = page.getByRole("link", { name: /공동인증서/ }).first();
          if (await link.isVisible().catch(() => false))
            await link.click({ timeout: 3_000 }).catch(() => {});
        }
        await page.waitForTimeout(2_000);
      }
      if (!modalReady) {
        throw new DriverLicenseError(
          "ANYSIGN 공동인증서 모달 안정화 실패 (30초 초과)",
          "CERT_DIALOG_FAILED",
        );
      }
    }

    // ── 4. memorystorage 미디어 선택 + P12 파일 업로드 ───────────────────
    step("인증서 업로드 중");
    await page.locator("#xwup_media_memorystorage").click({ timeout: 5_000 });

    // input[type='file'] 등장 대기
    await page.waitForFunction(
      "document.querySelectorAll(\"input[type='file']\").length > 0",
      { timeout: 8_000 },
    ).catch(() => {});

    const fileCount = await page.locator("input[type='file']").count();
    if (fileCount === 0) {
      throw new DriverLicenseError("P12 파일 input 미발견", "CERT_UPLOAD_FAILED");
    }
    await page.locator("input[type='file']").first().setInputFiles(certTmpPath!);
    logger.info("P12 setInputFiles 완료");
    await page.waitForTimeout(2_000);

    // ── 5. 서브레이어 P12 암호 입력 ──────────────────────────────────────
    // setInputFiles 후 ANYSIGN이 P12 복호화 암호를 요구하는 서브레이어 표시
    // (input id = xwup_inputpasswd_tek_input1, TEK 가상키보드 방식)
    step("인증서 암호 입력 중");
    const subPwInput = page.locator("#xwup_inputpasswd_tek_input1");
    if (await subPwInput.isVisible().catch(() => false)) {
      await subPwInput.click({ timeout: 3_000 }).catch(() => {});
      // pressSequentially: TEK 키입력 이벤트를 트리거해야 ANYSIGN이 암호를 처리함
      await subPwInput.pressSequentially(certPassword, { delay: 40 });
      logger.info("서브레이어 P12 암호 입력 완료 (TEK)");
      await page.waitForTimeout(300);
    } else {
      logger.warn("xwup_inputpasswd_tek_input1 미발견 — 서브레이어 없이 계속");
    }

    // 서브레이어 확인 클릭 (xwup_ok)
    if (await page.locator("#xwup_ok").isVisible().catch(() => false)) {
      await page.locator("#xwup_ok").click({ timeout: 5_000 });
      logger.info("서브레이어 xwup_ok 클릭");
      await page.waitForTimeout(2_500);
    }

    // ── 6. 메인 인증서 목록 암호 입력 + OkButton ─────────────────────────
    const mainPwInput = page.locator("#xwup_certselect_lite_input1");
    if (await mainPwInput.isVisible().catch(() => false)) {
      await mainPwInput.fill(certPassword);
      logger.info("메인 인증서 암호 입력 완료");
    }
    await page.waitForTimeout(500);

    const okBtn = page.locator("#xwup_OkButton");
    if (await okBtn.isVisible().catch(() => false)) {
      await okBtn.click({ force: true, timeout: 12_000 });
      logger.info("xwup_OkButton 클릭 — 전자서명 요청");
      await page.waitForTimeout(2_000);
    } else {
      // xwup_ok 클릭 후 모달이 자동으로 닫히고 서명까지 완료된 경우
      logger.info("xwup_OkButton 불필요 — xwup_ok 후 자동 서명 완료");
    }

    // ── 7. xTsign_sign_ok (전자서명 확인 팝업 — 나타나는 경우만) ─────────
    for (let i = 0; i < 5; i++) {
      if (await page.locator("#xTsign_sign_ok").isVisible().catch(() => false)) {
        await page.locator("#xTsign_sign_ok").click({ timeout: 5_000 });
        logger.info("xTsign_sign_ok 클릭");
        break;
      }
      await page.waitForTimeout(1_000);
    }
    await page.waitForTimeout(3_000);

    // ── 8. 운전면허 진위확인 폼 입력 ─────────────────────────────────────
    // xwup_ok 클릭 후 cert auth가 완료되면 selectDrvLicnsCertInfo 페이지로 자동 전환됨.
    step("운전면허 정보 입력 중");

    // 공지 팝업 / 점검 모달 처리 (나타나는 경우만)
    await page.waitForTimeout(1_000);
    // 상단 배너 팝업 닫기 버튼
    await page.locator("button:has-text('팝업닫기'), button:has-text('닫기'), [id*='closeBtn']")
      .first().click({ timeout: 2_000 }).catch(() => {});
    // 서비스 점검 모달 — 취소 클릭해 현재 페이지 유지 시도
    await page.locator("button:has-text('취소')").first()
      .click({ timeout: 2_000 }).catch(() => {});
    await page.waitForTimeout(500);

    // 이름 필드가 보일 때까지 대기 (최대 20초)
    const dlNameInput = page.locator("[placeholder='이름을 입력해주세요']").first();
    await dlNameInput.waitFor({ state: "visible", timeout: DOM_TIMEOUT });
    await dlNameInput.fill(params.name);

    await page.locator("[placeholder='생년월일을 입력해주세요']").first().fill(params.rrnFront);
    await page.locator("[placeholder='운전면허번호를 입력해주세요']").first().fill(params.licenseNumber);
    await page.locator("[placeholder='암호일련번호를 입력해주세요']").first().fill(params.serialNumber);
    logger.info("운전면허 정보 입력 완료");

    // ── 9. 캡차 해결 루프 ────────────────────────────────────────────────
    step("캡차 해결 중");
    let captchaSolver: CaptchaSolver = "groq";
    let solverFailCount = 0;

    /** 캡차 이미지 새로고침 버튼 클릭 */
    const refreshCaptcha = async (): Promise<void> => {
      try {
        // safedriving의 캡차 새로고침: 캡차 이미지 옆의 새로고침 아이콘 클릭
        const btn = page.locator(
          "[onclick*='captcha'], img[alt*='새로고침'], img[alt*='refresh'], " +
          "button:has-text('새로고침'), a:has-text('새로고침')",
        ).first();
        await btn.waitFor({ state: "visible", timeout: 1_500 });
        await btn.click();
        await page.waitForTimeout(600);
        logger.info("캡차 새로고침 완료");
      } catch { /* 버튼 없으면 무시 */ }
    };

    // 캡차 text input — 실제 placeholder: "문자를 입력해주세요"
    const captchaTextInput = page.locator("[placeholder='문자를 입력해주세요']").first();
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

      // 다음 버튼 클릭 (실제 텍스트: "다음 >")
      await page.getByRole("button", { name: /다음/ }).first().click();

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
