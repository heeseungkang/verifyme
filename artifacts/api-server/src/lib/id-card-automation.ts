/**
 * 주민등록증 본인확인 자동화 — 금융인증서(개인용) 방식
 *
 * ─ 최초 1회 setup ─────────────────────────────────────────────────────────
 *   setupRequest()  : gov.kr 접속 → 금융인증서 개인용 → 전화/생년월일/이름 입력
 *                     → "다음부터 본인인증 생략하기" 체크 → "문자인증" 클릭
 *                     → 페이지를 열어둔 채 대기 (in-memory live session)
 *   setupConfirm()  : SMS OTP 입력 → PIN 2회 입력 → 프로필 저장
 *
 * ─ 이후 요청 ────────────────────────────────────────────────────────────
 *   verifyIdCard()  : 저장된 프로필로 금융인증서 로드 → PIN만 입력
 *                     → 성명/주민번호/발급일자 입력 → 캡차 → 결과 파싱
 *
 * 환경변수 (secrets):
 *   FINAUTH_PIN       : 6자리 숫자 PIN  (e.g. "110700")
 *   FINAUTH_PHONE     : 본인 전화번호   (e.g. "010-4430-9113")
 *   FINAUTH_BIRTHDATE : 생년월일        (e.g. "1976/02/01")
 *   FINAUTH_NAME      : 성명            (e.g. "강희승")
 *
 * 프로필 저장 위치: FINAUTH_PROFILE_DIR env 또는 ~/govkr-finauth
 */

import { mkdirSync, existsSync } from "fs";
import { join } from "path";
import { homedir } from "os";
import { type BrowserContext, type Page, type FrameLocator } from "playwright";
import { logger } from "./logger";
import { browserPool } from "./browser-pool";
import { backupProfileToStorage } from "./profile-storage";
import { startCapture, stopCapture } from "./carrier-shots";

const GOVKR_URL = "https://www.gov.kr/main?a=AA090UserJuminIsCertApp&img=031#noaction";
const NAV_TIMEOUT  = 45_000;
const DOM_TIMEOUT  = 20_000;
const MAX_CAPTCHA_TRIES = 6;

const GROQ_URL   = "https://api.groq.com/openai/v1/chat/completions";
const GEMINI_URL = "https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent";
const OPENAI_URL = "https://api.openai.com/v1/chat/completions";

const CAPTCHA_PROMPT = "이 보안문자 이미지에서 숫자만 읽어 주세요. 숫자만 그대로 답하고 다른 설명은 하지 마세요.";

export function getProfileDir(): string {
  return process.env.FINAUTH_PROFILE_DIR ?? join(homedir(), "govkr-finauth");
}

// ---------------------------------------------------------------------------
// Error class
// ---------------------------------------------------------------------------
export class IdCardError extends Error {
  constructor(
    message: string,
    public readonly code:
      | "SETUP_REQUIRED"
      | "SETUP_IN_PROGRESS"
      | "NO_SETUP_SESSION"
      | "PIN_ENTRY_FAILED"
      | "CAPTCHA_FAILED"
      | "TIMEOUT"
      | "FAILED"
      | "PAGE_ERROR",
  ) {
    super(message);
    this.name = "IdCardError";
  }
}

// ---------------------------------------------------------------------------
// Persistent context helpers
// ---------------------------------------------------------------------------
async function openPersistentPage(): Promise<{ page: Page; context: BrowserContext }> {
  const profileDir = getProfileDir();
  mkdirSync(profileDir, { recursive: true });
  return browserPool.newPersistentPage(profileDir);
}

// ---------------------------------------------------------------------------
// Iframe helpers — 금융인증서 UI는 iFrame ↳ iFrame 구조
// ---------------------------------------------------------------------------
/**
 * 금융인증서 내부 frame을 찾는다.
 * gov.kr 페이지에서 "금융인증서" 클릭 후 나타나는 iframe 두 개를 순서대로 통과한다.
 * 실제 iframe title은 한글이나 Playwright 레코더가 깨지는 경우가 있으므로
 * 위치(nth) 기반으로 탐색한 뒤 내부 버튼 존재 여부로 검증한다.
 */
async function getCertFrame(page: Page): Promise<FrameLocator> {
  // 외부 iframe (금융인증서 팝업)
  const outerCandidates = [
    page.frameLocator('iframe[title*="인증"]').first(),
    page.frameLocator('iframe[src*="nfid"]').first(),
    page.frameLocator('iframe[src*="cert"]').first(),
    page.frameLocator('iframe').first(),
  ];

  for (const outer of outerCandidates) {
    // 내부 iframe (실제 UI)
    const innerCandidates = [
      outer.frameLocator('iframe[title*="인증"]').first(),
      outer.frameLocator('iframe[src*="nfid"]').first(),
      outer.frameLocator('iframe').first(),
    ];
    for (const inner of innerCandidates) {
      try {
        // 내부 frame에 버튼이 존재하면 올바른 frame으로 판단
        await inner.getByRole("button").first().waitFor({ timeout: 3_000 });
        return inner;
      } catch { /* try next */ }
    }
    // outer frame 자체에 버튼이 있는 경우 (중첩 없음)
    try {
      await outer.getByRole("button").first().waitFor({ timeout: 3_000 });
      return outer;
    } catch { /* try next */ }
  }
  throw new IdCardError("금융인증서 iframe을 찾을 수 없습니다", "PAGE_ERROR");
}

// ---------------------------------------------------------------------------
// 숫자 키패드 입력 (버튼 클릭 방식 — 금융인증서 PIN/OTP)
// ---------------------------------------------------------------------------
async function enterDigitsViaKeypad(
  frame: FrameLocator,
  digits: string,
  page: Page,
): Promise<void> {
  for (const digit of digits) {
    const btn = frame.getByRole("button", { name: digit, exact: true }).first();
    await btn.waitFor({ state: "visible", timeout: DOM_TIMEOUT });
    await btn.click();
    await page.waitForTimeout(120);
  }
}

// ---------------------------------------------------------------------------
// 캡차 해결 (Groq → Gemini → OpenAI)
// ---------------------------------------------------------------------------
type CaptchaSolver = "groq" | "gemini" | "openai";

async function solveCaptchaWithGroq(imgBuf: Buffer): Promise<string> {
  const apiKey = process.env.GROQ_API_KEY;
  if (!apiKey) throw new IdCardError("GROQ_API_KEY 미설정", "CAPTCHA_FAILED");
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
  if (!resp.ok) throw new IdCardError(`Groq ${resp.status}`, "CAPTCHA_FAILED");
  const data = (await resp.json()) as { choices: Array<{ message: { content: string } }> };
  return (data.choices[0]?.message?.content ?? "").trim().replace(/\D/g, "");
}

async function solveCaptchaWithGemini(imgBuf: Buffer): Promise<string> {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) throw new IdCardError("GEMINI_API_KEY 미설정", "CAPTCHA_FAILED");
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
  if (!resp.ok) throw new IdCardError(`Gemini ${resp.status}`, "CAPTCHA_FAILED");
  const data = (await resp.json()) as {
    candidates: Array<{ content: { parts: Array<{ text?: string }> } }>;
  };
  return (data.candidates?.[0]?.content?.parts?.[0]?.text ?? "").trim().replace(/\D/g, "");
}

async function solveCaptchaWithOpenAI(imgBuf: Buffer): Promise<string> {
  const apiKey = process.env.OPENAI_API_KEY;
  if (!apiKey) throw new IdCardError("OPENAI_API_KEY 미설정", "CAPTCHA_FAILED");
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
  if (!resp.ok) throw new IdCardError(`OpenAI ${resp.status}`, "CAPTCHA_FAILED");
  const data = (await resp.json()) as { choices: Array<{ message: { content: string } }> };
  return (data.choices[0]?.message?.content ?? "").trim().replace(/\D/g, "");
}

async function solveCaptcha(imgBuf: Buffer, solver: CaptchaSolver): Promise<string> {
  if (solver === "gemini") return solveCaptchaWithGemini(imgBuf);
  if (solver === "openai") return solveCaptchaWithOpenAI(imgBuf);
  return solveCaptchaWithGroq(imgBuf);
}

function nextSolver(s: CaptchaSolver): CaptchaSolver {
  return s === "groq" ? "gemini" : s === "gemini" ? "openai" : "groq";
}

async function screenshotCaptcha(page: Page): Promise<Buffer> {
  const candidates = [
    "img[id*='captcha' i]", "img[class*='captcha' i]", "img[src*='captcha' i]",
    ".captcha img", "#captchaArea img",
  ];
  for (const sel of candidates) {
    try {
      const el = page.locator(sel).first();
      await el.waitFor({ state: "visible", timeout: 3_000 });
      return await el.screenshot();
    } catch { /* try next */ }
  }
  // 폴백: 입력란 주변 스크린샷
  try {
    const inputEl = page.getByRole("textbox", { name: "입력확인" }).first();
    const box = await inputEl.boundingBox();
    if (box) {
      return await page.screenshot({
        clip: { x: Math.max(0, box.x - 160), y: Math.max(0, box.y - 80), width: 220, height: 80 },
      });
    }
  } catch { /* ignore */ }
  throw new IdCardError("캡차 이미지를 찾을 수 없습니다", "CAPTCHA_FAILED");
}

// ---------------------------------------------------------------------------
// gov.kr 결과 파싱
// ---------------------------------------------------------------------------
async function parseResult(page: Page): Promise<{ verified: boolean; message: string }> {
  const body = await page.evaluate("document.body.innerText").catch(() => "") as string;
  if (body.includes("입력하신 내용은 등록된 내용과 일치합니다"))
    return { verified: true,  message: "입력하신 내용은 등록된 내용과 일치합니다" };
  if (body.includes("일치하지 않습니다"))
    return { verified: false, message: "입력하신 내용이 등록된 내용과 일치하지 않습니다" };
  return { verified: false, message: `알 수 없는 응답: ${body.slice(0, 200)}` };
}

// ---------------------------------------------------------------------------
// gov.kr 초기 진입 (공통)
// ---------------------------------------------------------------------------
async function navigateToGovKrFinancialCert(page: Page): Promise<void> {
  await page.goto(GOVKR_URL, { waitUntil: "domcontentloaded", timeout: NAV_TIMEOUT });
  await page.waitForTimeout(1_500);
  await page.getByRole("button", { name: "인증서 인증하고 진위 확인하기" }).click();
  await page.waitForTimeout(1_000);
  await page.getByRole("link", { name: "금융인증서" }).click();
  await page.waitForTimeout(800);
  await page.getByRole("link", { name: "개인용" }).click();
  await page.waitForTimeout(1_500);
}

// ============================================================
// ── SETUP 흐름 ─────────────────────────────────────────────
// ============================================================

interface SetupLiveSession {
  page: Page;
  context: BrowserContext;
  expiresAt: Date;
}
let _setupSession: SetupLiveSession | null = null;

/** 최초 인증서 등록 요청 — SMS OTP 발송 단계 */
export async function setupRequest(): Promise<void> {
  if (_setupSession && new Date() < _setupSession.expiresAt) {
    throw new IdCardError("이미 진행 중인 설정 세션이 있습니다. setupConfirm()으로 OTP를 입력하세요.", "SETUP_IN_PROGRESS");
  }
  // 기존 만료 세션 정리
  if (_setupSession) {
    await _setupSession.context.close().catch(() => {});
    _setupSession = null;
  }

  const phone     = process.env.FINAUTH_PHONE;
  const birthdate = process.env.FINAUTH_BIRTHDATE;
  const name      = process.env.FINAUTH_NAME;
  if (!phone || !birthdate || !name) {
    throw new IdCardError("FINAUTH_PHONE / FINAUTH_BIRTHDATE / FINAUTH_NAME 환경변수 미설정", "FAILED");
  }

  const { page, context: ctx } = await openPersistentPage();

  try {
    await navigateToGovKrFinancialCert(page);
    const frame = await getCertFrame(page);

    // ── 디버깅: 프레임 내 모든 input 목록을 로그로 출력 ──────────────────
    try {
      const inputs = await frame.locator("input").evaluateAll((els) =>
        els.map((el) => ({
          id:          el.id,
          name:        (el as HTMLInputElement).name,
          type:        (el as HTMLInputElement).type,
          placeholder: (el as HTMLInputElement).placeholder,
          maxlength:   (el as HTMLInputElement).maxLength,
          visible:     el.getBoundingClientRect().width > 0,
        }))
      );
      logger.info({ inputs }, "금융인증서 setup: 프레임 input 목록");
    } catch (debugErr) {
      logger.warn({ err: String(debugErr) }, "금융인증서 setup: input 목록 로깅 실패");
    }

    // 전화번호 입력 — 여러 selector를 순서대로 시도
    const PHONE_SELECTORS = [
      'input[placeholder*="010"]',
      'input[placeholder*="핸드폰"]',
      'input[placeholder*="휴대폰"]',
      'input[placeholder*="휴대전화"]',
      'input[name*="phone"]',
      'input[name*="Phone"]',
      'input[name*="mobile"]',
      'input[name*="Mobile"]',
      'input[name*="mphone"]',
      'input[type="tel"]',
      'input[maxlength="11"]',
      'input[maxlength="13"]',
    ];
    let phoneInput = frame.locator(PHONE_SELECTORS.join(", ")).first();
    try {
      await phoneInput.waitFor({ state: "visible", timeout: DOM_TIMEOUT });
    } catch {
      // 마지막 수단: 보이는 input 중 첫 번째
      logger.warn("전화번호 input selector 실패 — 첫 번째 visible input 시도");
      phoneInput = frame.locator("input:visible").first();
      await phoneInput.waitFor({ state: "visible", timeout: 5_000 });
    }
    // 하이픈 제거 후 입력 (010-1234-5678 → 01012345678)
    const phonePlain = phone.replace(/-/g, "");
    await phoneInput.fill(phonePlain);

    // 생년월일 입력 — 여러 selector 시도
    const BIRTH_SELECTORS = [
      'input[placeholder*="1900"]',
      'input[placeholder*="생년월일"]',
      'input[name*="birth"]',
      'input[name*="Birth"]',
    ];
    const birthInput = frame.locator(BIRTH_SELECTORS.join(", ")).first();
    await birthInput.waitFor({ state: "visible", timeout: DOM_TIMEOUT });
    await birthInput.fill(birthdate);

    // 이름 입력 — 여러 selector 시도
    const NAME_SELECTORS = [
      'input[placeholder*="홍길동"]',
      'input[placeholder*="이름"]',
      'input[placeholder*="성명"]',
      'input[name*="name"]',
      'input[name*="Name"]',
      'input[name*="userName"]',
    ];
    const nameInput = frame.locator(NAME_SELECTORS.join(", ")).first();
    await nameInput.waitFor({ state: "visible", timeout: DOM_TIMEOUT });
    await nameInput.fill(name);

    // "다음부터 본인인증 생략하기" 체크
    await frame.getByText("다음부터 본인인증 생략하기").click();
    await page.waitForTimeout(300);

    // 문자인증 클릭 → SMS 발송
    await frame.getByRole("button", { name: "문자인증" }).click();
    await page.waitForTimeout(1_000);

    // 세션 보관 (5분 TTL)
    _setupSession = { page, context: ctx, expiresAt: new Date(Date.now() + 5 * 60 * 1000) };
    logger.info("금융인증서 setup: SMS 발송 완료, OTP 대기 중");
  } catch (e) {
    await ctx.close().catch(() => {});
    throw e;
  }
}

/** 최초 인증서 등록 완료 — SMS OTP 입력 + PIN 설정 */
export async function setupConfirm(smsOtp: string): Promise<void> {
  if (!_setupSession || new Date() >= _setupSession.expiresAt) {
    await _setupSession?.context.close().catch(() => {});
    _setupSession = null;
    throw new IdCardError("진행 중인 설정 세션이 없거나 만료됐습니다. setupRequest()부터 다시 시작하세요.", "NO_SETUP_SESSION");
  }

  const pin = process.env.FINAUTH_PIN;
  if (!pin || !/^\d{6}$/.test(pin)) {
    throw new IdCardError("FINAUTH_PIN 환경변수 미설정 또는 6자리 숫자가 아님", "FAILED");
  }

  const { page, context } = _setupSession;

  try {
    const frame = await getCertFrame(page);

    // SMS OTP 입력 (키패드 버튼 클릭)
    logger.info({ otp: smsOtp }, "금융인증서 setup: SMS OTP 입력");
    await enterDigitsViaKeypad(frame, smsOtp, page);
    await frame.getByRole("button", { name: "확인" }).click();
    await page.waitForTimeout(1_500);

    // PIN 첫 번째 입력
    logger.info("금융인증서 setup: PIN 첫 번째 입력");
    await enterDigitsViaKeypad(frame, pin, page);
    await frame.getByRole("button", { name: "확인" }).click();
    await page.waitForTimeout(1_000);

    // PIN 두 번째 입력 (확인)
    logger.info("금융인증서 setup: PIN 확인 입력");
    await enterDigitsViaKeypad(frame, pin, page);
    // 마지막 확인 버튼 (있을 경우)
    try {
      await frame.getByRole("button", { name: "확인" }).click({ timeout: 3_000 });
    } catch { /* 마지막 확인 없는 경우 무시 */ }
    await page.waitForTimeout(2_000);

    logger.info({ profileDir: getProfileDir() }, "금융인증서 setup 완료 — 프로필 저장됨");

    // Object Storage에 백업 (컨테이너 재시작 대비)
    backupProfileToStorage(getProfileDir()).catch((e) => {
      logger.error({ err: String(e) }, "금융인증서 프로필 Object Storage 백업 실패");
    });
  } finally {
    await context.close().catch(() => {});
    _setupSession = null;
  }
}

/** 설정 세션이 활성화되어 있는지 확인 */
export function getSetupSessionStatus(): "active" | "expired" | "none" {
  if (!_setupSession) return "none";
  if (new Date() >= _setupSession.expiresAt) return "expired";
  return "active";
}

/** 금융인증서 프로필이 이미 저장되어 있는지 확인 */
export function isProfileSetup(): boolean {
  const profileDir = getProfileDir();
  return existsSync(profileDir) && existsSync(join(profileDir, "Default"));
}

// ============================================================
// ── 일반 인증 흐름 ──────────────────────────────────────────
// ============================================================

export interface IdCardParams {
  name:      string;
  rrnFront:  string; // 주민번호 앞 6자리
  rrnBack:   string; // 주민번호 뒤 7자리
  issueDate: string; // 발급일자 YYYYMMDD
}

export interface IdCardResult {
  verified: boolean;
  message:  string;
}

/**
 * 금융인증서 기반 주민등록증 진위확인
 * 사전 조건: setupRequest() + setupConfirm() 완료 (프로필 저장된 상태)
 */
export async function verifyIdCard(
  params: IdCardParams,
  onStep?: (step: string) => void,
  sessionId?: string,
): Promise<IdCardResult> {
  const { name, rrnFront, rrnBack, issueDate } = params;
  const pin = process.env.FINAUTH_PIN;
  if (!pin || !/^\d{6}$/.test(pin)) {
    throw new IdCardError("FINAUTH_PIN 환경변수 미설정 또는 6자리 숫자가 아님", "FAILED");
  }

  const step = (s: string) => { logger.info({ step: s }, "IdCard step"); onStep?.(s); };

  step("브라우저 시작 중");
  const { page, context: ctx } = await openPersistentPage();
  if (sessionId) startCapture(sessionId, page);

  try {
    // ── 1. gov.kr 접속 및 금융인증서 선택 ─────────────────────────────
    step("gov.kr 접속 중");
    await navigateToGovKrFinancialCert(page);

    // ── 2. 금융인증서 iframe 진입 ─────────────────────────────────────
    step("금융인증서 iframe 진입");
    const frame = await getCertFrame(page);

    // ── 3. PIN 입력 (저장된 인증서가 있으면 PIN만 요청) ──────────────
    step(`PIN 입력 중`);
    // PIN 입력창(키패드)이 보일 때까지 대기
    try {
      await frame.getByRole("button", { name: pin[0], exact: true })
        .first()
        .waitFor({ state: "visible", timeout: 8_000 });
    } catch {
      // PIN 키패드가 없음 → 인증서가 저장되지 않은 상태
      throw new IdCardError(
        "저장된 금융인증서가 없습니다. POST /v1/verify/id-card/setup/request 로 먼저 설정하세요.",
        "SETUP_REQUIRED",
      );
    }
    await enterDigitsViaKeypad(frame, pin, page);
    await frame.getByRole("button", { name: "확인" }).click();
    await page.waitForTimeout(2_000);

    // ── 4. 성명 입력 ──────────────────────────────────────────────────
    step("성명 입력");
    const nameBox = page.getByRole("textbox", { name: /성명/ }).first();
    await nameBox.waitFor({ state: "visible", timeout: DOM_TIMEOUT });
    await nameBox.fill(name);
    await nameBox.press("Tab");

    // ── 5. 주민등록번호 입력 ──────────────────────────────────────────
    step("주민등록번호 입력");
    const rrnFrontBox = page.getByRole("textbox", { name: /주민\s*등록번호\s*앞/ }).first();
    await rrnFrontBox.waitFor({ state: "visible", timeout: DOM_TIMEOUT });
    await rrnFrontBox.fill(rrnFront);
    await rrnFrontBox.press("Tab");

    const rrnBackBox = page.getByRole("textbox", { name: /주민\s*등록번호\s*뒷/ }).first();
    await rrnBackBox.waitFor({ state: "visible", timeout: DOM_TIMEOUT });
    await rrnBackBox.fill(rrnBack);
    await rrnBackBox.press("Tab");

    // ── 6. 발급일자 입력 ──────────────────────────────────────────────
    step("발급일자 입력");
    const issueDateBox = page.getByRole("textbox", { name: /발급일자/ }).first();
    await issueDateBox.waitFor({ state: "visible", timeout: DOM_TIMEOUT });
    await issueDateBox.fill(issueDate);
    await page.waitForTimeout(300);

    // ── 7. 캡차 해결 루프 ─────────────────────────────────────────────
    let captchaSolver: CaptchaSolver = "groq";

    for (let attempt = 1; attempt <= MAX_CAPTCHA_TRIES; attempt++) {
      step(`캡차 해결 중 (시도 ${attempt}/${MAX_CAPTCHA_TRIES}, solver: ${captchaSolver})`);

      const captchaImg = await screenshotCaptcha(page);
      let captchaText = "";
      try {
        captchaText = await solveCaptcha(captchaImg, captchaSolver);
      } catch (e) {
        logger.warn({ err: String(e) }, "캡차 솔버 실패, 전환");
        captchaSolver = nextSolver(captchaSolver);
        continue;
      }

      if (!captchaText || captchaText.length < 4) {
        logger.warn({ captchaText }, "캡차 응답이 너무 짧음");
        captchaSolver = nextSolver(captchaSolver);
        continue;
      }

      logger.info({ attempt, captchaText, captchaSolver }, "캡차 해결");

      const captchaInput = page.getByRole("textbox", { name: /입력확인/ }).first();
      await captchaInput.waitFor({ state: "visible", timeout: DOM_TIMEOUT });
      await captchaInput.fill("");
      await captchaInput.fill(captchaText);

      step("확인하기 클릭");
      await page.getByRole("button", { name: "확인하기" }).click();
      await page.waitForTimeout(2_500);

      const bodyText = await page.evaluate("document.body.innerText").catch(() => "") as string;

      if (bodyText.includes("등록된 내용과 일치") || bodyText.includes("일치하지 않습니다")) {
        return parseResult(page);
      }
      if (bodyText.includes("보안문자") || bodyText.includes("입력확인") || bodyText.includes("다시 입력")) {
        logger.warn({ attempt, captchaText }, "캡차 거부됨, 재시도");
        captchaSolver = nextSolver(captchaSolver);
        await page.waitForTimeout(800);
        continue;
      }

      logger.warn({ bodyText: bodyText.slice(0, 300) }, "예상치 못한 페이지 상태");
      break;
    }

    throw new IdCardError("캡차 최대 시도 횟수 초과", "CAPTCHA_FAILED");
  } finally {
    if (sessionId) stopCapture(sessionId, "완료");
    await page.close().catch(() => {});
    await ctx.close().catch(() => {});
  }
}
