/**
 * 주민등록증 본인확인 자동화
 *
 * 대상: https://www.gov.kr/main?a=AA090UserJuminIsCertApp&img=031#noaction
 * 흐름: 공동인증서(yessign) → 성명·주민번호·발급일자 입력 → 캡차 → 진위 확인
 *
 * 사전 조건:
 *   CERT_P12_B64  : base64-encoded PKCS#12 인증서 파일
 *   CERT_PASS     : 인증서 비밀번호
 *   GROQ_API_KEY / GEMINI_API_KEY / OPENAI_API_KEY : 캡차 해결용 (우선순위 순)
 *
 * NPKI 디렉터리 구조 (런타임에 CERT_P12_B64 에서 추출):
 *   ~/NPKI/yessign/USER/강희승()/signCert.der
 *   ~/NPKI/yessign/USER/강희승()/signPri.key
 */

import { execSync } from "child_process";
import { existsSync, mkdirSync, writeFileSync, unlinkSync } from "fs";
import { join } from "path";
import { tmpdir, homedir } from "os";
import type { Page, BrowserContext } from "playwright";
import { browserPool } from "./browser-pool";
import { logger } from "./logger";

const GOVKR_URL = "https://www.gov.kr/main?a=AA090UserJuminIsCertApp&img=031#noaction";
const NAV_TIMEOUT  = 45_000;
const DOM_TIMEOUT  = 20_000;
const MAX_CAPTCHA_TRIES = 6;

const GROQ_URL   = "https://api.groq.com/openai/v1/chat/completions";
const GEMINI_URL = "https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent";
const OPENAI_URL = "https://api.openai.com/v1/chat/completions";

const CAPTCHA_PROMPT =
  "이 보안문자 이미지에서 숫자만 읽어 주세요. 숫자만 그대로 답하고 다른 설명은 하지 마세요.";

// ---------------------------------------------------------------------------
// Error class
// ---------------------------------------------------------------------------
export class IdCardError extends Error {
  constructor(
    message: string,
    public readonly code:
      | "CERT_SETUP_FAILED"
      | "CERT_NOT_FOUND"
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
// NPKI 인증서 추출 및 디렉터리 설정
// ---------------------------------------------------------------------------
export async function setupNpkiCert(): Promise<void> {
  const certB64 = process.env.CERT_P12_B64;
  const certPass = process.env.CERT_PASS;

  if (!certB64) throw new IdCardError("CERT_P12_B64 환경변수 미설정", "CERT_SETUP_FAILED");
  if (!certPass) throw new IdCardError("CERT_PASS 환경변수 미설정", "CERT_SETUP_FAILED");

  // Subject CN 파싱 — 기본값은 "강희승()"
  const certDir = join(homedir(), "NPKI", "yessign", "USER", "강희승()");
  const signCertPath = join(certDir, "signCert.der");

  // 이미 추출된 경우 재사용
  if (existsSync(signCertPath)) {
    logger.info({ certDir }, "NPKI cert already exists — reusing");
    return;
  }

  mkdirSync(certDir, { recursive: true });

  const tmpP12 = join(tmpdir(), `cert-${Date.now()}.p12`);
  try {
    writeFileSync(tmpP12, Buffer.from(certB64, "base64"));

    const passArg = `pass:${certPass}`;

    // signCert.der 추출
    execSync(
      [
        `openssl pkcs12 -in "${tmpP12}" -clcerts -nokeys -passin "${passArg}" 2>/dev/null`,
        `| openssl x509 -outform DER -out "${signCertPath}" 2>/dev/null`,
      ].join(" "),
      { timeout: 15_000 },
    );

    // signPri.key 추출 (암호화 유지: pkcs8 DER + 원래 패스로 재암호화)
    const keyPemTmp = join(tmpdir(), `key-${Date.now()}.pem`);
    execSync(
      `openssl pkcs12 -in "${tmpP12}" -nocerts -nodes -passin "${passArg}" -out "${keyPemTmp}" 2>/dev/null`,
      { timeout: 15_000 },
    );
    execSync(
      `openssl pkcs8 -topk8 -inform PEM -outform DER -in "${keyPemTmp}" -out "${join(certDir, "signPri.key")}" -passout "${passArg}" 2>/dev/null`,
      { timeout: 15_000 },
    );
    try { unlinkSync(keyPemTmp); } catch { /* ignore */ }

    logger.info({ certDir }, "NPKI cert extracted successfully");
  } catch (e) {
    throw new IdCardError(`인증서 추출 실패: ${String(e)}`, "CERT_SETUP_FAILED");
  } finally {
    try { unlinkSync(tmpP12); } catch { /* ignore */ }
  }
}

// ---------------------------------------------------------------------------
// 캡차 해결 함수 (Groq → Gemini → OpenAI)
// ---------------------------------------------------------------------------
type CaptchaSolver = "groq" | "gemini" | "openai";

async function solveCaptchaWithGroq(imageBuffer: Buffer): Promise<string> {
  const apiKey = process.env.GROQ_API_KEY;
  if (!apiKey) throw new IdCardError("GROQ_API_KEY 미설정", "CAPTCHA_FAILED");
  const base64 = imageBuffer.toString("base64");
  const resp = await fetch(GROQ_URL, {
    method: "POST",
    headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      model: "meta-llama/llama-4-scout-17b-16e-instruct",
      messages: [{ role: "user", content: [
        { type: "image_url", image_url: { url: `data:image/png;base64,${base64}` } },
        { type: "text", text: CAPTCHA_PROMPT },
      ]}],
      max_tokens: 20,
      temperature: 0.05,
    }),
  });
  if (!resp.ok) throw new IdCardError(`Groq API ${resp.status}`, "CAPTCHA_FAILED");
  const data = (await resp.json()) as { choices: Array<{ message: { content: string } }> };
  return (data.choices[0]?.message?.content ?? "").trim().replace(/\D/g, "");
}

async function solveCaptchaWithGemini(imageBuffer: Buffer): Promise<string> {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) throw new IdCardError("GEMINI_API_KEY 미설정", "CAPTCHA_FAILED");
  const base64 = imageBuffer.toString("base64");
  const resp = await fetch(`${GEMINI_URL}?key=${apiKey}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      contents: [{ parts: [
        { inline_data: { mime_type: "image/png", data: base64 } },
        { text: CAPTCHA_PROMPT },
      ]}],
      generationConfig: { maxOutputTokens: 20, temperature: 0.05 },
    }),
  });
  if (!resp.ok) throw new IdCardError(`Gemini API ${resp.status}`, "CAPTCHA_FAILED");
  const data = (await resp.json()) as {
    candidates: Array<{ content: { parts: Array<{ text?: string }> } }>;
  };
  const raw = data.candidates?.[0]?.content?.parts?.[0]?.text ?? "";
  return raw.trim().replace(/\D/g, "");
}

async function solveCaptchaWithOpenAI(imageBuffer: Buffer): Promise<string> {
  const apiKey = process.env.OPENAI_API_KEY;
  if (!apiKey) throw new IdCardError("OPENAI_API_KEY 미설정", "CAPTCHA_FAILED");
  const base64 = imageBuffer.toString("base64");
  const resp = await fetch(OPENAI_URL, {
    method: "POST",
    headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      model: "gpt-4o-mini",
      messages: [{ role: "user", content: [
        { type: "image_url", image_url: { url: `data:image/png;base64,${base64}` } },
        { type: "text", text: CAPTCHA_PROMPT },
      ]}],
      max_tokens: 20,
      temperature: 0.05,
    }),
  });
  if (!resp.ok) throw new IdCardError(`OpenAI API ${resp.status}`, "CAPTCHA_FAILED");
  const data = (await resp.json()) as { choices: Array<{ message: { content: string } }> };
  return (data.choices[0]?.message?.content ?? "").trim().replace(/\D/g, "");
}

async function solveCaptcha(imageBuffer: Buffer, solver: CaptchaSolver): Promise<string> {
  if (solver === "gemini") return solveCaptchaWithGemini(imageBuffer);
  if (solver === "openai") return solveCaptchaWithOpenAI(imageBuffer);
  return solveCaptchaWithGroq(imageBuffer);
}

function nextSolver(current: CaptchaSolver): CaptchaSolver {
  if (current === "groq") return "gemini";
  if (current === "gemini") return "openai";
  return "groq";
}

// ---------------------------------------------------------------------------
// 페이지에서 캡차 이미지 스크린샷
// ---------------------------------------------------------------------------
async function screenshotCaptcha(page: Page): Promise<Buffer> {
  // gov.kr 주민등록증 진위확인 페이지의 캡차 이미지 선택자 (우선순위 순)
  const candidates = [
    "img[id*='captcha' i]",
    "img[class*='captcha' i]",
    "img[src*='captcha' i]",
    ".captcha img",
    "#captchaArea img",
    "img[alt*='captcha' i]",
    "img[alt*='보안']",
  ];
  for (const sel of candidates) {
    try {
      const el = page.locator(sel).first();
      await el.waitFor({ state: "visible", timeout: 3_000 });
      const buf = await el.screenshot();
      return buf;
    } catch { /* try next */ }
  }
  // 폴백: 입력확인 텍스트박스 주변 스크린샷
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
// 페이지 결과 파싱
// ---------------------------------------------------------------------------
async function parseResult(page: Page): Promise<{ verified: boolean; message: string }> {
  try {
    const bodyText = await page.evaluate(() => document.body.innerText);
    if (bodyText.includes("입력하신 내용은 등록된 내용과 일치합니다")) {
      return { verified: true, message: "입력하신 내용은 등록된 내용과 일치합니다" };
    }
    if (bodyText.includes("일치하지 않습니다")) {
      return { verified: false, message: "입력하신 내용이 등록된 내용과 일치하지 않습니다" };
    }
    if (bodyText.includes("오류") || bodyText.includes("실패")) {
      return { verified: false, message: `오류: ${bodyText.slice(0, 200)}` };
    }
    return { verified: false, message: `알 수 없는 응답: ${bodyText.slice(0, 200)}` };
  } catch {
    return { verified: false, message: "결과 파싱 실패" };
  }
}

// ---------------------------------------------------------------------------
// 공개 인터페이스
// ---------------------------------------------------------------------------
export interface IdCardParams {
  name: string;
  rrnFront: string;  // 주민번호 앞 6자리
  rrnBack: string;   // 주민번호 뒤 7자리
  issueDate: string; // 발급일자 YYYYMMDD
  certName?: string; // 인증서 목록에서 표시되는 이름 (기본: name과 동일)
}

export interface IdCardResult {
  verified: boolean;
  message: string;
}

export async function verifyIdCard(
  params: IdCardParams,
  onStep?: (step: string) => void,
): Promise<IdCardResult> {
  const { name, rrnFront, rrnBack, issueDate, certName } = params;
  const certPass = process.env.CERT_PASS;
  if (!certPass) throw new IdCardError("CERT_PASS 환경변수 미설정", "CERT_SETUP_FAILED");

  const step = (s: string) => {
    logger.info({ step: s }, "IdCard verification step");
    onStep?.(s);
  };

  step("NPKI 인증서 설정 중");
  await setupNpkiCert();

  step("브라우저 시작 중");
  const { page, context } = await browserPool.newPage();

  try {
    // ── 1. gov.kr 접속 ────────────────────────────────────────────────────
    step("gov.kr 접속 중");
    await page.goto(GOVKR_URL, { waitUntil: "domcontentloaded", timeout: NAV_TIMEOUT });
    await page.waitForTimeout(1_500);

    // ── 2. 인증서 인증 버튼 클릭 ──────────────────────────────────────────
    step("인증서 인증하고 진위 확인하기 클릭");
    await page.getByRole("button", { name: "인증서 인증하고 진위 확인하기" }).click();
    await page.waitForTimeout(1_000);

    // ── 3. 공동인증서 탭 선택 ─────────────────────────────────────────────
    step("공동인증서 탭 선택");
    await page.getByRole("link", { name: "공동인증서" }).click();
    await page.waitForTimeout(800);

    // ── 4. 하드디스크 라디오 선택 ─────────────────────────────────────────
    step("하드디스크 선택");
    await page.getByRole("radio", { name: "하드디스크" }).click();
    await page.waitForTimeout(1_500);

    // ── 5. 인증서 클릭 ────────────────────────────────────────────────────
    const displayName = certName ?? name;
    step(`인증서 선택: ${displayName}`);
    // 인증서 목록에서 이름으로 선택 — 여러 표현 시도
    const certLocators = [
      page.getByText(new RegExp(`${displayName}\\s*\\(`), { exact: false }).first(),
      page.getByText(`${displayName}()`, { exact: false }).first(),
      page.getByText(displayName, { exact: false }).first(),
    ];
    let certClicked = false;
    for (const loc of certLocators) {
      try {
        await loc.waitFor({ state: "visible", timeout: 5_000 });
        await loc.click();
        certClicked = true;
        break;
      } catch { /* try next */ }
    }
    if (!certClicked) {
      throw new IdCardError(
        `인증서 목록에서 "${displayName}"을 찾지 못했습니다. CrossCertEx 플러그인이 설치되어 있는지, NPKI 디렉터리가 올바른지 확인하세요.`,
        "CERT_NOT_FOUND",
      );
    }
    await page.waitForTimeout(500);

    // ── 6. 인증서 암호 입력 ───────────────────────────────────────────────
    step("인증서 암호 입력");
    const pwBox = page.getByRole("textbox", { name: /인증서\s*암호/ }).first();
    await pwBox.waitFor({ state: "visible", timeout: DOM_TIMEOUT });
    await pwBox.fill(certPass);
    await page.getByRole("button", { name: "확인", exact: true }).click();
    await page.waitForTimeout(1_500);

    // ── 7. 성명 입력 ──────────────────────────────────────────────────────
    step("성명 입력");
    const nameBox = page.getByRole("textbox", { name: /성명/ }).first();
    await nameBox.waitFor({ state: "visible", timeout: DOM_TIMEOUT });
    await nameBox.fill(name);
    await nameBox.press("Tab");

    // ── 8. 주민등록번호 입력 ──────────────────────────────────────────────
    step("주민등록번호 입력");
    const rrnFrontBox = page.getByRole("textbox", { name: /주민\s*등록번호\s*앞/ }).first();
    await rrnFrontBox.waitFor({ state: "visible", timeout: DOM_TIMEOUT });
    await rrnFrontBox.fill(rrnFront);
    await rrnFrontBox.press("Tab");

    const rrnBackBox = page.getByRole("textbox", { name: /주민\s*등록번호\s*뒷/ }).first();
    await rrnBackBox.waitFor({ state: "visible", timeout: DOM_TIMEOUT });
    await rrnBackBox.fill(rrnBack);
    await rrnBackBox.press("Tab");

    // ── 9. 발급일자 입력 ──────────────────────────────────────────────────
    step("발급일자 입력");
    const issueDateBox = page.getByRole("textbox", { name: /발급일자/ }).first();
    await issueDateBox.waitFor({ state: "visible", timeout: DOM_TIMEOUT });
    await issueDateBox.fill(issueDate);
    await page.waitForTimeout(300);

    // ── 10. 캡차 해결 루프 ───────────────────────────────────────────────
    let captchaSolver: CaptchaSolver = "groq";

    for (let attempt = 1; attempt <= MAX_CAPTCHA_TRIES; attempt++) {
      step(`캡차 해결 중 (시도 ${attempt}/${MAX_CAPTCHA_TRIES}, solver: ${captchaSolver})`);

      // 캡차 이미지 스크린샷
      const captchaImg = await screenshotCaptcha(page);
      logger.info({ attempt, solver: captchaSolver, imgBytes: captchaImg.length }, "Captcha screenshot captured");

      // AI 캡차 해결
      let captchaText: string;
      try {
        captchaText = await solveCaptcha(captchaImg, captchaSolver);
      } catch (e) {
        logger.warn({ err: String(e), solver: captchaSolver }, "Captcha solver failed, switching");
        captchaSolver = nextSolver(captchaSolver);
        continue;
      }

      if (!captchaText || captchaText.length < 4) {
        logger.warn({ captchaText, solver: captchaSolver }, "Captcha answer too short, retrying");
        captchaSolver = nextSolver(captchaSolver);
        continue;
      }

      logger.info({ attempt, solver: captchaSolver, captchaText }, "Captcha solved");

      // 캡차 입력
      const captchaInput = page.getByRole("textbox", { name: /입력확인/ }).first();
      await captchaInput.waitFor({ state: "visible", timeout: DOM_TIMEOUT });
      await captchaInput.fill("");
      await captchaInput.fill(captchaText);

      // 확인하기 버튼 클릭
      step("확인하기 클릭");
      await page.getByRole("button", { name: "확인하기" }).click();
      await page.waitForTimeout(2_500);

      // 결과 확인
      const bodyText = await page.evaluate(() => document.body.innerText).catch(() => "");

      if (
        bodyText.includes("입력하신 내용은 등록된") ||
        bodyText.includes("일치합니다") ||
        bodyText.includes("일치하지 않습니다")
      ) {
        // 최종 결과
        return parseResult(page);
      }

      // 캡차 오류 시 다시 시도
      if (
        bodyText.includes("보안문자") ||
        bodyText.includes("입력확인") ||
        bodyText.includes("다시 입력")
      ) {
        logger.warn({ attempt, captchaText }, "Captcha rejected, retrying with better solver");
        captchaSolver = nextSolver(captchaSolver);
        // 새 캡차 로드 대기
        await page.waitForTimeout(1_000);
        continue;
      }

      // 예상치 못한 상태 — 페이지 새로 분석
      logger.warn({ attempt, bodyText: bodyText.slice(0, 300) }, "Unexpected page state after captcha submit");
      break;
    }

    // MAX_CAPTCHA_TRIES 초과
    throw new IdCardError("캡차 최대 시도 횟수 초과", "CAPTCHA_FAILED");
  } finally {
    await page.close().catch(() => {});
    await context.close().catch(() => {});
  }
}
