/**
 * SKT 공인알림문자 포털 본인인증 자동화
 *
 * 대상: https://mpost.sktelecom.com/logIn
 *
 * DOM 분석 (2026-06-26):
 *   폼: #divSmsCertify > form#frmSmsCertify
 *   - #name           성명
 *   - #frnYn          내/외국인 select (Y=내국인, N=외국인)
 *   - #ssnoFronBrdt   생년월일 YYYYMMDD 8자리 (placeholder: ex))
 *   - #sexClcd        성별코드 hidden (1=남, 2=여)
 *   - #radioMen1      남 라디오
 *   - #radioGirl1     여 라디오
 *   - #imgCaptchaS    캡차 이미지 (src=/captchaImg.do)
 *   - iptCaptchaS     캡차 입력 (label: 보안문자, 최대 6자리)
 *   - reloadCaptchaS() 캡차 새로고침
 *   - #celpNum        휴대폰번호 (placeholder: '-' 없이 입력)
 *   - #certAllCheck1  전체 동의 (span:has-text('모든 항목에 전체 동의합니다') 클릭으로 토글)
 *   - certCheck5~8    개별 필수 약관
 *   - 인증요청 버튼:  <a role="link">인증요청</a>  (id=#certReq 폴백)
 *   - #ctifNo         OTP 입력
 *   - OTP 확인: factorSmsAuthConfNew('frmSmsCertify', 'certCheck')
 *   - 인증 AJAX: /logIn/smsCerfCertify.ajax
 *
 * 속도 최적화 (2026-06-27):
 *   - 페이지 로드 후 waitForSelector('#divSmsCertify') 로 고정 sleep(1200) 제거
 *   - 필드 간 불필요한 sleep 제거 (필드 fill은 순차적이지만 딜레이 없음)
 *   - 동의 클릭: Playwright 레코딩 기준 span 직접 클릭
 *   - 캡차 입력: JS evaluate 대신 Playwright fill() 사용
 *   - 폴링 루프 sleep(400) → sleep(150) + Promise.race 조기 탈출
 *   - 캡차 새로고침 대기 sleep(1000) → sleep(500)
 *   - 인증요청: <a role="link">인증요청</a> 우선, #certReq 폴백
 *
 * 캡차: GROQ Vision API → Gemini → OpenAI (순서대로 폴백)
 */

import type { Page, BrowserContext } from "playwright";
import type { CarrierAutomation, CarrierRequestParams, RequestOtpHooks } from "./types";
import { browserPool } from "../browser-pool";
import { logger } from "../logger";
import { sleep } from "../stealth";

const SKT_MPOST_URL = "https://mpost.sktelecom.com/logIn";
const GROQ_VISION_URL = "https://api.groq.com/openai/v1/chat/completions";
const GEMINI_VISION_URL = "https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent";
const OPENAI_VISION_URL = "https://api.openai.com/v1/chat/completions";
const MAX_CAPTCHA_TRIES = 6;
const NAV_TIMEOUT = 40_000;
const DOM_TIMEOUT = 15_000;

export class SktMpostError extends Error {
  constructor(
    message: string,
    public readonly code:
      | "FAILED"
      | "TIMEOUT"
      | "CAPTCHA_FAILED"
      | "AGREEMENT_FAILED"
      | "NOT_SKT_SUBSCRIBER"
      | "PAGE_ERROR",
  ) {
    super(message);
    this.name = "SktMpostError";
  }
}

/** YYMMDD(6자리) 또는 YYYYMMDD(8자리) → YYYYMMDD */
function toBirthday8(birthdate: string, genderDigit: string): string {
  if (birthdate.length === 8) return birthdate;
  const gd = Number(genderDigit);
  const prefix = gd === 3 || gd === 4 ? "20" : "19";
  return prefix + birthdate.slice(0, 6);
}

/** genderDigit → sexClcd (1=남, 2=여) */
function toSexClcd(genderDigit: string): "1" | "2" {
  const gd = Number(genderDigit);
  return gd === 1 || gd === 3 ? "1" : "2";
}

type CaptchaSolver = "groq" | "gemini" | "openai";

const CAPTCHA_PROMPT =
  "이 보안문자 이미지에 있는 문자를 읽어주세요. 숫자와 영문자만 포함합니다. 해당 문자만 답하고 다른 설명은 하지 마세요.";

async function solveCaptchaWithGroq(imageBuffer: Buffer): Promise<string> {
  const apiKey = process.env.GROQ_API_KEY;
  if (!apiKey) throw new SktMpostError("GROQ_API_KEY 미설정", "CAPTCHA_FAILED");
  const base64 = imageBuffer.toString("base64");
  const resp = await fetch(GROQ_VISION_URL, {
    method: "POST",
    headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      model: "meta-llama/llama-4-scout-17b-16e-instruct",
      messages: [{
        role: "user",
        content: [
          { type: "image_url", image_url: { url: `data:image/png;base64,${base64}` } },
          { type: "text", text: CAPTCHA_PROMPT },
        ],
      }],
      max_tokens: 20,
      temperature: 0.05,
    }),
  });
  if (!resp.ok) {
    const errBody = await resp.text().catch(() => "");
    throw new SktMpostError(`GROQ API 오류 ${resp.status}: ${errBody}`, "CAPTCHA_FAILED");
  }
  const data = (await resp.json()) as { choices: Array<{ message: { content: string } }> };
  return (data.choices[0]?.message?.content ?? "").trim().replace(/[^a-zA-Z0-9]/g, "");
}

async function solveCaptchaWithGemini(imageBuffer: Buffer): Promise<string> {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) throw new SktMpostError("GEMINI_API_KEY 미설정", "CAPTCHA_FAILED");
  const base64 = imageBuffer.toString("base64");
  const resp = await fetch(`${GEMINI_VISION_URL}?key=${apiKey}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      contents: [{
        parts: [
          { inline_data: { mime_type: "image/png", data: base64 } },
          { text: CAPTCHA_PROMPT },
        ],
      }],
      generationConfig: { maxOutputTokens: 20, temperature: 0.05 },
    }),
  });
  if (!resp.ok) {
    const errBody = await resp.text().catch(() => "");
    throw new SktMpostError(`Gemini API 오류 ${resp.status}: ${errBody}`, "CAPTCHA_FAILED");
  }
  const data = (await resp.json()) as {
    candidates: Array<{ content: { parts: Array<{ text?: string }> } }>;
  };
  const raw = data.candidates?.[0]?.content?.parts?.[0]?.text ?? "";
  return raw.trim().replace(/[^a-zA-Z0-9]/g, "");
}

async function solveCaptchaWithOpenAI(imageBuffer: Buffer): Promise<string> {
  const apiKey = process.env.OPENAI_API_KEY;
  if (!apiKey) throw new SktMpostError("OPENAI_API_KEY 미설정", "CAPTCHA_FAILED");
  const base64 = imageBuffer.toString("base64");
  const resp = await fetch(OPENAI_VISION_URL, {
    method: "POST",
    headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      model: "gpt-4o-mini",
      messages: [{
        role: "user",
        content: [
          { type: "image_url", image_url: { url: `data:image/png;base64,${base64}` } },
          { type: "text", text: CAPTCHA_PROMPT },
        ],
      }],
      max_tokens: 20,
      temperature: 0.05,
    }),
  });
  if (!resp.ok) {
    const errBody = await resp.text().catch(() => "");
    throw new SktMpostError(`OpenAI API 오류 ${resp.status}: ${errBody}`, "CAPTCHA_FAILED");
  }
  const data = (await resp.json()) as { choices: Array<{ message: { content: string } }> };
  return (data.choices[0]?.message?.content ?? "").trim().replace(/[^a-zA-Z0-9]/g, "");
}

async function solveCaptcha(imageBuffer: Buffer, solver: CaptchaSolver): Promise<string> {
  if (solver === "gemini") return solveCaptchaWithGemini(imageBuffer);
  if (solver === "openai") return solveCaptchaWithOpenAI(imageBuffer);
  return solveCaptchaWithGroq(imageBuffer);
}

function classifyMsg(msg: string): SktMpostError {
  const m = msg.toLowerCase();
  if (m.includes("skt") || m.includes("가입자") || m.includes("스케이텔레콤")) {
    return new SktMpostError(`SKT 가입자가 아닙니다: ${msg}`, "NOT_SKT_SUBSCRIBER");
  }
  if (m.includes("보안문자") || m.includes("captcha") || m.includes("자동입력방지")) {
    return new SktMpostError(`캡차 오류: ${msg}`, "CAPTCHA_FAILED");
  }
  return new SktMpostError(msg, "FAILED");
}

// SKT mpost 필수 약관 id 목록
const SKT_REQUIRED_CHECKS = ["certCheck5", "certCheck6", "certCheck7", "certCheck8"];

/** 개별 필수 약관이 모두 체크됐는지 확인 */
async function areTermsChecked(page: Page): Promise<boolean> {
  return page
    .evaluate(
      (ids) =>
        ids.every((id) => (document.getElementById(id) as HTMLInputElement | null)?.checked),
      SKT_REQUIRED_CHECKS,
    )
    .catch(() => false);
}

/**
 * 전체 동의 클릭 — Playwright 레코딩 기준:
 *   page.locator('#frmSmsCertify span').filter({ hasText: '모든 항목에 전체 동의합니다' }).click()
 */
async function clickAgreeAll(page: Page): Promise<void> {
  // 1순위: Playwright 레코딩 그대로
  const spanEl = page
    .locator("#frmSmsCertify span")
    .filter({ hasText: "모든 항목에 전체 동의합니다" });
  const spanCount = await spanEl.count().catch(() => 0);
  if (spanCount > 0) {
    await spanEl.first().click({ force: true });
    return;
  }
  // 2순위: label[for='certAllCheck1']
  await page.click("label[for='certAllCheck1']", { force: true }).catch(() => {});
}

/**
 * 인증요청 버튼 클릭 — Playwright 레코딩 기준:
 *   page.getByRole('link', { name: '인증요청' }).click()
 */
async function clickRequestOtp(page: Page): Promise<void> {
  // 1순위: role=link 텍스트 '인증요청'
  const linkEl = page.getByRole("link", { name: "인증요청" });
  const linkCount = await linkEl.count().catch(() => 0);
  if (linkCount > 0) {
    await linkEl.first().click();
    return;
  }
  // 2순위: #certReq (id 기반)
  await page.click("#certReq").catch(() => {});
}

export const sktMpostAutomation: CarrierAutomation = {
  carrier: "skt" as const,

  async requestOtp(
    params: CarrierRequestParams,
    hooks?: RequestOtpHooks,
  ): Promise<{ page: Page; context: BrowserContext }> {
    const phone = params.phone.replace(/-/g, "");
    const name = params.name ?? "";
    const genderDigit = params.genderDigit ?? "1";
    const birthday8 = toBirthday8(params.birthdate ?? "", genderDigit);
    const sexClcd = toSexClcd(genderDigit);
    // 외국인 여부: genderDigit 5~8 또는 별도 파라미터로 판단 (기본값: 내국인 Y)
    const isForeigner = params.isForeigner === true ? "N" : "Y";

    const { page, context } = await browserPool.newPage();
    hooks?.onPage?.(page);
    hooks?.setStep?.("mpost.sktelecom.com 접속 중");

    let dialogMsg = "";
    page.on("dialog", async (dialog) => {
      const msg = dialog.message();
      logger.info({ msg }, "SKT mpost: dialog");
      dialogMsg = msg;
      await dialog.accept();
    });

    // ── 페이지 로드 ───────────────────────────────────────────────────────────
    try {
      await page.goto(SKT_MPOST_URL, { timeout: NAV_TIMEOUT, waitUntil: "domcontentloaded" });
    } catch (e) {
      await context.close().catch(() => {});
      throw new SktMpostError(`페이지 로드 실패: ${e}`, "PAGE_ERROR");
    }

    // 고정 sleep(1200) 대신 실제 DOM 대기 (최대 15초)
    await page
      .waitForSelector("#divSmsCertify", { state: "visible", timeout: DOM_TIMEOUT })
      .catch(async () => {
        // SMS 탭이 기본이 아닌 경우 탭 전환 시도
        await page
          .locator("a:has-text('SMS'), button:has-text('SMS'), [onclick*=\"sms\"]")
          .first()
          .click()
          .catch(() => {});
        await page
          .waitForSelector("#divSmsCertify", { state: "visible", timeout: 5_000 })
          .catch(() => {});
      });

    hooks?.setStep?.("정보 입력 중");

    // ── 성명 ─────────────────────────────────────────────────────────────────
    await page.fill("#divSmsCertify #name", name);

    // ── 내/외국인 선택 (파라미터 기반) ───────────────────────────────────────
    await page.selectOption("#divSmsCertify #frnYn", isForeigner).catch(() => {});

    // ── 생년월일 ─────────────────────────────────────────────────────────────
    await page.fill("#divSmsCertify #ssnoFronBrdt", birthday8);

    // ── 성별 라디오 & sexClcd hidden 필드 ────────────────────────────────────
    if (sexClcd === "1") {
      await page.check("#radioMen1").catch(() =>
        page.click("label[for='radioMen1']", { force: true }).catch(() => {}),
      );
    } else {
      await page.check("#radioGirl1").catch(() =>
        page.click("label[for='radioGirl1']", { force: true }).catch(() => {}),
      );
    }
    // hidden 필드도 직접 설정 (라디오 onclick이 안 도는 headless 상황 대비)
    await page.evaluate((v) => {
      const el = document.getElementById("sexClcd") as HTMLInputElement | null;
      if (el) el.value = v;
    }, sexClcd);

    // ── 전화번호 ─────────────────────────────────────────────────────────────
    await page.fill("#divSmsCertify #celpNum", phone);

    // ── 전체 동의 클릭 ───────────────────────────────────────────────────────
    hooks?.setStep?.("약관 동의");
    await clickAgreeAll(page);
    // 체크 결과 대기 (최대 1초, 50ms 간격)
    let agreeChecked = false;
    for (let i = 0; i < 20; i++) {
      agreeChecked = await areTermsChecked(page);
      if (agreeChecked) break;
      await sleep(50);
    }

    // 폴백: 개별 약관 직접 클릭
    if (!agreeChecked) {
      logger.warn("SKT mpost: 전체동의 미적용 — 개별 약관 클릭 폴백");
      for (const id of SKT_REQUIRED_CHECKS) {
        const unchecked = await page
          .evaluate((cid) => !(document.getElementById(cid) as HTMLInputElement | null)?.checked, id)
          .catch(() => false);
        if (unchecked) {
          await page.click(`label[for='${id}']`, { force: true }).catch(() => {});
          await sleep(80);
        }
      }
      agreeChecked = await areTermsChecked(page);
    }

    if (!agreeChecked) {
      await context.close().catch(() => {});
      throw new SktMpostError("필수 약관 동의 적용 실패", "AGREEMENT_FAILED");
    }

    // ── 캡차 해결 루프 ───────────────────────────────────────────────────────
    // 솔버 순서: GROQ → Gemini (불일치 1회) → OpenAI (불일치 2회)
    let otpSent = false;
    let currentSolver: CaptchaSolver = "groq";
    let captchaMismatchCount = 0;

    for (let attempt = 1; attempt <= MAX_CAPTCHA_TRIES; attempt++) {
      hooks?.setStep?.(`캡차 해결 중 (${attempt}/${MAX_CAPTCHA_TRIES}, solver=${currentSolver})`);

      // 캡차 이미지 새로고침 (1회차 제외)
      if (attempt > 1) {
        await page
          .evaluate(() => {
            const w = window as unknown as Record<string, unknown>;
            if (typeof w.reloadCaptchaS === "function") {
              (w.reloadCaptchaS as () => void)();
            }
          })
          .catch(() => {});
        // 새 이미지 로딩 대기 (500ms — 이전 1000ms에서 단축)
        await sleep(500);
      }

      // 캡차 이미지 스크린샷
      let captchaText = "";
      try {
        const captchaEl = page.locator("#imgCaptchaS");
        await captchaEl.waitFor({ timeout: 8_000 });
        const imgBuffer = await captchaEl.screenshot({ type: "png" });
        captchaText = await solveCaptcha(imgBuffer, currentSolver);
        logger.info({ attempt, solver: currentSolver, captchaText }, "SKT mpost: 캡차 인식");
      } catch (e) {
        logger.warn({ attempt, solver: currentSolver, err: String(e) }, "SKT mpost: 캡차 인식 실패");
        if (attempt === MAX_CAPTCHA_TRIES) {
          await context.close().catch(() => {});
          throw new SktMpostError(`캡차 인식 실패 (${currentSolver})`, "CAPTCHA_FAILED");
        }
        continue;
      }

      if (!captchaText) {
        logger.warn({ attempt }, "SKT mpost: 캡차 텍스트 빈 값");
        continue;
      }

      // ── 캡차 입력 ────────────────────────────────────────────────────────
      // Playwright 레코딩 기준: getByRole('textbox', { name: '보안문자' }) 직접 fill()
      // 내부적으로 divSmsCertify 스코프 내 visible input 선택
      const captchaFilled = await (async () => {
        // 1순위: visible input[name='iptCaptchaS'] 직접 fill
        const captchaInput = page
          .locator("#divSmsCertify input[name='iptCaptchaS']")
          .filter({ visible: true })
          .first();
        const captchaInputCount = await captchaInput.count().catch(() => 0);
        if (captchaInputCount > 0) {
          await captchaInput.fill(captchaText);
          return true;
        }
        // 2순위: role=textbox name='보안문자'
        const byRole = page.getByRole("textbox", { name: "보안문자" });
        const byRoleCount = await byRole.count().catch(() => 0);
        if (byRoleCount > 0) {
          await byRole.first().fill(captchaText);
          return true;
        }
        return false;
      })();

      if (!captchaFilled) {
        // 최후 폴백: JS evaluate로 value 직접 설정
        await page.evaluate((text) => {
          const candidates = Array.from(
            document.querySelectorAll<HTMLInputElement>("#divSmsCertify input[name='iptCaptchaS']"),
          );
          const target =
            candidates.find((el) => el.type !== "hidden" && el.offsetParent !== null) ??
            candidates[0];
          if (!target) return;
          target.focus();
          target.value = text;
          target.dispatchEvent(new Event("input", { bubbles: true }));
          target.dispatchEvent(new Event("change", { bubbles: true }));
          target.dispatchEvent(new KeyboardEvent("keyup", { bubbles: true }));
        }, captchaText);
      }

      // ── 제출 전 불변식 검증 ───────────────────────────────────────────────
      const preSubmit = await page.evaluate((ids) => {
        const agreed = ids.every(
          (id) => (document.getElementById(id) as HTMLInputElement | null)?.checked,
        );
        const captcha = Array.from(
          document.querySelectorAll<HTMLInputElement>("#divSmsCertify input[name='iptCaptchaS']"),
        ).find((el) => el.type !== "hidden" && el.offsetParent !== null);
        return { agreed, captchaValue: (captcha?.value ?? "").trim() };
      }, SKT_REQUIRED_CHECKS);

      if (!preSubmit.agreed) {
        logger.warn({ attempt }, "SKT mpost: 필수 약관 미동의 — 동의 재시도");
        await clickAgreeAll(page);
        await sleep(200);
        const reAgreed = await areTermsChecked(page);
        if (!reAgreed) {
          await context.close().catch(() => {});
          throw new SktMpostError("필수 약관 동의 적용 실패", "AGREEMENT_FAILED");
        }
      }

      if (!preSubmit.captchaValue) {
        logger.warn({ attempt }, "SKT mpost: 캡차 입력값 비어있음 — 재시도");
        continue;
      }

      // ── OTP 요청 AJAX 응답 캡처 ──────────────────────────────────────────
      let ajaxResult: Record<string, unknown> | null = null;
      let routeHandled = false;
      const routeHandler = async (route: import("playwright").Route) => {
        if (routeHandled) { await route.continue().catch(() => {}); return; }
        routeHandled = true;
        try {
          const res = await route.fetch();
          const body = await res.text();
          try { ajaxResult = JSON.parse(body) as Record<string, unknown>; }
          catch { ajaxResult = { raw: body }; }
          logger.info({ ajaxResult }, "SKT mpost: OTP 요청 AJAX 응답");
          await route.fulfill({ response: res, body });
        } catch { await route.continue().catch(() => {}); }
      };
      await page.route("**/logIn/*.ajax", routeHandler);

      hooks?.setStep?.("인증요청 중");
      dialogMsg = "";

      // 인증요청 버튼 클릭
      await clickRequestOtp(page);

      // 버튼 클릭 후 onClick만 실행되고 fnSmsReq가 안 도는 경우 직접 호출
      // — 단, 300ms 후 타이머/OTP 필드가 아직 없을 때만
      await sleep(300);
      const earlyOtpActive = await page.evaluate(() => {
        const timer = document.getElementById("timer");
        const ctifNo = document.getElementById("ctifNo") as HTMLInputElement | null;
        return (
          (timer?.textContent?.trim() !== "") ||
          (ctifNo && !ctifNo.disabled && ctifNo.offsetParent !== null)
        );
      }).catch(() => false);

      if (!earlyOtpActive) {
        await page
          .evaluate(() => {
            const w = window as unknown as Record<string, (...args: string[]) => void>;
            if (typeof w.fnSmsReq === "function") {
              w.fnSmsReq("frmSmsCertify", "certCheck", "N", "Y");
            }
          })
          .catch(() => {});
      }

      // ── 결과 대기 (최대 15초, 150ms 폴링) ───────────────────────────────
      let captchaMismatch = false;
      const deadline = Date.now() + 15_000;

      while (Date.now() < deadline) {
        await sleep(150);

        // ── 네이티브 dialog ──────────────────────────────────────────────
        if (dialogMsg) {
          const msg = dialogMsg;
          dialogMsg = "";
          logger.warn({ attempt, solver: currentSolver, msg }, "SKT mpost: 인증요청 dialog 에러");

          const isCaptchaMismatch =
            msg.includes("이미지에 나오는 문자와 입력한 문자가 불일치") ||
            msg.includes("보안문자") ||
            msg.includes("자동입력") ||
            msg.includes("captcha");

          if (isCaptchaMismatch) {
            captchaMismatch = true;
          } else {
            await page.unroute("**/logIn/*.ajax", routeHandler).catch(() => {});
            await context.close().catch(() => {});
            throw classifyMsg(msg);
          }
          break;
        }

        // ── HTML 커스텀 팝업 ─────────────────────────────────────────────
        const htmlMismatch = await page
          .evaluate(() => {
            const b = document.body?.innerText ?? "";
            return (
              b.includes("이미지에 나오는 문자와 입력한 문자가 불일치") ||
              b.includes("보안문자가 일치하지 않")
            );
          })
          .catch(() => false);

        if (htmlMismatch) {
          logger.warn({ attempt, solver: currentSolver }, "SKT mpost: HTML 팝업 캡차 불일치 감지");
          await page
            .evaluate(() => {
              const btns = Array.from(
                document.querySelectorAll<HTMLButtonElement>("button, a.btn, input[type='button']"),
              );
              const confirmBtn = btns.find(
                (el) => el.innerText?.trim() === "확인" || el.value === "확인",
              );
              if (confirmBtn) { confirmBtn.click(); return; }
            })
            .catch(() => {});
          await page.click("button:has-text('확인')").catch(() => {});
          captchaMismatch = true;
          break;
        }

        // ── OTP 타이머 시작 ──────────────────────────────────────────────
        const timerActive = await page.evaluate(() => {
          const timer = document.getElementById("timer");
          const ctifNo = document.getElementById("ctifNo") as HTMLInputElement | null;
          return (
            (timer?.textContent?.trim() !== "") ||
            (ctifNo && !ctifNo.disabled && ctifNo.offsetParent !== null)
          );
        }).catch(() => false);

        if (timerActive) {
          logger.info({ attempt }, "SKT mpost: OTP 타이머 시작 — SMS 발송 성공");
          otpSent = true;
          await page.unroute("**/logIn/*.ajax", routeHandler).catch(() => {});
          break;
        }

        // ── AJAX 응답 처리 ───────────────────────────────────────────────
        if (ajaxResult !== null) {
          const r = ajaxResult;
          ajaxResult = null;
          await page.unroute("**/logIn/*.ajax", routeHandler).catch(() => {});
          const rc = String(r["resultCd"] ?? r["code"] ?? r["result"] ?? "");
          if (rc === "00" || rc === "0" || rc === "success") {
            logger.info({ attempt, rc }, "SKT mpost: OTP 요청 성공 (AJAX)");
            otpSent = true;
          } else {
            logger.warn({ attempt, r }, "SKT mpost: OTP 요청 실패 (AJAX)");
          }
          break;
        }
      }

      if (!otpSent) {
        await page.unroute("**/logIn/*.ajax", routeHandler).catch(() => {});
      }

      if (otpSent) break;

      // 캡차 불일치 → 솔버 업그레이드
      if (captchaMismatch) {
        captchaMismatchCount++;
        if (captchaMismatchCount === 1 && currentSolver === "groq") {
          currentSolver = "gemini";
          logger.info({ attempt }, "SKT mpost: 캡차 불일치 — Gemini로 솔버 전환");
        } else if (captchaMismatchCount >= 2 && currentSolver !== "openai") {
          currentSolver = "openai";
          logger.info({ attempt }, "SKT mpost: 캡차 불일치 반복 — OpenAI로 솔버 전환");
        }
      }
    }

    if (!otpSent) {
      await context.close().catch(() => {});
      throw new SktMpostError(
        `캡차 ${MAX_CAPTCHA_TRIES}회 시도 후에도 인증요청 실패`,
        "CAPTCHA_FAILED",
      );
    }

    hooks?.setStep?.("OTP 대기 중");
    return { page, context };
  },

  async confirmOtp(page: Page, code: string): Promise<boolean> {
    try {
      const otpPageUrl = page.url();

      // OTP 입력
      await page.fill("#ctifNo", code.trim());

      // 결과 수집 채널
      let otpResult: Record<string, unknown> | null = null;
      let navigated = false;

      await page.route("**/logIn/smsCerfCertify.ajax", async (route) => {
        const res = await route.fetch();
        const body = await res.text();
        try { otpResult = JSON.parse(body) as Record<string, unknown>; }
        catch { otpResult = { raw: body }; }
        logger.info({ otpResult }, "SKT mpost: smsCerfCertify.ajax 응답");
        await route.fulfill({ response: res, body });
      });

      const navPromise = page
        .waitForURL((url) => url.href !== otpPageUrl, { timeout: 15_000 })
        .then(() => { navigated = true; })
        .catch(() => {});

      // factorSmsAuthConfNew 실행
      await page.evaluate(() => {
        const w = window as unknown as Record<string, (...args: string[]) => void>;
        if (typeof w.factorSmsAuthConfNew === "function") {
          w.factorSmsAuthConfNew("frmSmsCertify", "certCheck");
        }
      });

      // AJAX 응답 또는 내비게이션 대기 (최대 15초, 150ms 폴링)
      const deadline = Date.now() + 15_000;
      while (Date.now() < deadline) {
        await sleep(150);

        if (navigated || page.url() !== otpPageUrl) {
          logger.info({ newUrl: page.url() }, "SKT mpost: OTP 후 페이지 이동 — 인증 성공");
          await page.unroute("**/logIn/smsCerfCertify.ajax").catch(() => {});
          return true;
        }

        if (otpResult !== null) {
          const r = otpResult;
          otpResult = null;
          await page.unroute("**/logIn/smsCerfCertify.ajax").catch(() => {});
          const rc = String(r["resultCd"] ?? r["code"] ?? r["result"] ?? "");
          if (rc === "00" || rc === "0" || rc === "success") {
            logger.info({ rc }, "SKT mpost: OTP 확인 성공 (AJAX)");
            return true;
          }
          logger.warn({ r }, "SKT mpost: OTP 확인 실패 (AJAX)");
          return false;
        }
      }

      await navPromise;
      await page.unroute("**/logIn/smsCerfCertify.ajax").catch(() => {});

      if (page.url() !== otpPageUrl) {
        logger.info({ newUrl: page.url() }, "SKT mpost: 루프 후 페이지 이동 확인 — 인증 성공");
        return true;
      }

      logger.warn("SKT mpost: OTP 확인 타임아웃");
      return false;
    } catch (e) {
      logger.warn({ err: String(e) }, "SKT mpost: confirmOtp 에러");
      return false;
    }
  },
};
