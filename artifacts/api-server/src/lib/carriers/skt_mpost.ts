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
 *   - iptCaptchaS     캡차 입력 (label: 보안문자)
 *   - reloadCaptchaS() 캡차 새로고침
 *   - #celpNum        휴대폰번호 (placeholder: '-' 없이 입력)
 *   - #certAllCheck1  전체 동의
 *   - certCheck5~8    개별 필수 약관
 *   - 인증요청:       <a role="link">인증요청</a> / #certReq 폴백
 *   - #ctifNo         OTP 입력
 *   - OTP 확인:       factorSmsAuthConfNew('frmSmsCertify', 'certCheck')
 *   - 인증 AJAX:      /logIn/smsCerfCertify.ajax
 *
 * 캡차: GROQ Vision → Gemini → OpenAI (불일치 시 솔버 업그레이드)
 */

import type { Page, BrowserContext } from "playwright";
import type { CarrierAutomation, CarrierRequestParams, RequestOtpHooks } from "./types";
import { browserPool } from "../browser-pool";
import { logger } from "../logger";
import { sleep } from "../stealth";

const SKT_MPOST_URL = "https://mpost.sktelecom.com/logIn";
const GROQ_VISION_URL = "https://api.groq.com/openai/v1/chat/completions";
const GEMINI_VISION_URL =
  "https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent";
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
      messages: [
        {
          role: "user",
          content: [
            { type: "image_url", image_url: { url: `data:image/png;base64,${base64}` } },
            { type: "text", text: CAPTCHA_PROMPT },
          ],
        },
      ],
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
      contents: [
        {
          parts: [
            { inline_data: { mime_type: "image/png", data: base64 } },
            { text: CAPTCHA_PROMPT },
          ],
        },
      ],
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
      messages: [
        {
          role: "user",
          content: [
            { type: "image_url", image_url: { url: `data:image/png;base64,${base64}` } },
            { type: "text", text: CAPTCHA_PROMPT },
          ],
        },
      ],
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

const SKT_REQUIRED_CHECKS = ["certCheck5", "certCheck6", "certCheck7", "certCheck8"];

async function areTermsChecked(page: Page): Promise<boolean> {
  return page
    .evaluate(
      (ids) =>
        ids.every((id) => (document.getElementById(id) as HTMLInputElement | null)?.checked),
      SKT_REQUIRED_CHECKS,
    )
    .catch(() => false);
}

/** 전체 동의 클릭 — Playwright 레코딩 기준 span 클릭 우선 */
async function clickAgreeAll(page: Page): Promise<void> {
  const spanEl = page
    .locator("#frmSmsCertify span")
    .filter({ hasText: "모든 항목에 전체 동의합니다" });
  const spanCount = await spanEl.count().catch(() => 0);
  if (spanCount > 0) {
    await spanEl.first().click({ force: true });
    return;
  }
  await page.click("label[for='certAllCheck1']", { force: true }).catch(() => {});
}

/** 인증요청 버튼 클릭 — role=link 우선, #certReq 폴백 */
async function clickRequestOtp(page: Page): Promise<void> {
  const linkEl = page.getByRole("link", { name: "인증요청" });
  const linkCount = await linkEl.count().catch(() => 0);
  if (linkCount > 0) {
    await linkEl.first().click();
    return;
  }
  await page.click("#certReq").catch(() => {});
}

/**
 * 캡차 이미지 새로고침 후 실제 로드 대기
 * reloadCaptchaS() → img src 변경 + naturalWidth > 0 확인
 */
async function reloadCaptchaAndWait(page: Page): Promise<void> {
  const oldSrc = await page
    .evaluate(
      () => (document.getElementById("imgCaptchaS") as HTMLImageElement | null)?.src ?? "",
    )
    .catch(() => "");

  await page
    .evaluate(() => {
      const w = window as unknown as Record<string, unknown>;
      if (typeof w.reloadCaptchaS === "function") (w.reloadCaptchaS as () => void)();
    })
    .catch(() => {});

  // src 변경 + 로드 완료 감지 (최대 5초, 폴백: sleep 600ms)
  await page
    .waitForFunction(
      (prev) => {
        const img = document.getElementById("imgCaptchaS") as HTMLImageElement | null;
        return img && img.src !== prev && img.complete && img.naturalWidth > 0;
      },
      oldSrc,
      { timeout: 5_000 },
    )
    .catch(() => sleep(600));
}

/**
 * 캡차 불일치 HTML 팝업의 "확인" 버튼 클릭 후 팝업 소멸 대기
 * SKT mpost는 window.alert 또는 커스텀 레이어 팝업을 사용한다.
 */
async function dismissMismatchPopup(page: Page): Promise<void> {
  // 팝업 렌더링 대기
  await sleep(300);

  const isVisible = await page
    .evaluate(() => {
      const b = document.body?.innerText ?? "";
      return (
        b.includes("이미지에 나오는 문자와 입력한 문자가 불일치") ||
        b.includes("보안문자가 일치하지 않")
      );
    })
    .catch(() => false);

  if (!isVisible) return;

  // 팝업/레이어 안 "확인" 버튼 우선, 없으면 전체 페이지에서 검색
  const clicked = await page
    .evaluate(() => {
      const selectors = [
        ".popup button",
        ".modal button",
        ".layer button",
        ".alert button",
        "[class*='pop'] button",
        "[class*='modal'] button",
        "[class*='layer'] button",
        "button",
        "a.btn",
        "input[type='button']",
      ];
      for (const sel of selectors) {
        const els = Array.from(document.querySelectorAll<HTMLElement>(sel));
        const ok = els.find((el) => {
          const t =
            el.textContent?.trim() ?? (el as HTMLInputElement).value?.trim() ?? "";
          return t === "확인" || t === "OK";
        });
        if (ok) {
          ok.click();
          return true;
        }
      }
      return false;
    })
    .catch(() => false);

  if (!clicked) {
    await page
      .locator("button:has-text('확인'), a:has-text('확인')")
      .first()
      .click({ force: true })
      .catch(() => {});
  }

  // 팝업 소멸 대기 (최대 3초)
  await page
    .waitForFunction(
      () => {
        const b = document.body?.innerText ?? "";
        return (
          !b.includes("이미지에 나오는 문자와 입력한 문자가 불일치") &&
          !b.includes("보안문자가 일치하지 않")
        );
      },
      { timeout: 3_000 },
    )
    .catch(() => {});
}

/**
 * 캡차 실패 후 폼 필드가 초기화됐는지 확인하고 빈 필드 재입력
 */
async function refillFormIfCleared(
  page: Page,
  params: { name: string; birthday8: string; phone: string; sexClcd: "1" | "2" },
): Promise<void> {
  const state = await page
    .evaluate(() => ({
      name: (document.getElementById("name") as HTMLInputElement | null)?.value ?? "",
      birthday: (document.getElementById("ssnoFronBrdt") as HTMLInputElement | null)?.value ?? "",
      phone: (document.getElementById("celpNum") as HTMLInputElement | null)?.value ?? "",
    }))
    .catch(() => ({ name: "", birthday: "", phone: "" }));

  const needsRefill = !state.name || !state.birthday || !state.phone;
  if (!state.name) await page.fill("#divSmsCertify #name", params.name).catch(() => {});
  if (!state.birthday)
    await page.fill("#divSmsCertify #ssnoFronBrdt", params.birthday8).catch(() => {});
  if (!state.phone) await page.fill("#divSmsCertify #celpNum", params.phone).catch(() => {});

  // sexClcd hidden 필드 재확인
  await page
    .evaluate((v) => {
      const el = document.getElementById("sexClcd") as HTMLInputElement | null;
      if (el && el.value !== v) el.value = v;
    }, params.sexClcd)
    .catch(() => {});

  if (needsRefill) {
    logger.info(
      { refilled: { name: !state.name, birthday: !state.birthday, phone: !state.phone } },
      "SKT mpost: 캡차 실패 후 폼 필드 재입력",
    );
  }
}

export const sktMpostAutomation: CarrierAutomation = {
  carrier: "skt" as const,
  portalId: "skt_mpost",

  async requestOtp(
    params: CarrierRequestParams,
    hooks?: RequestOtpHooks,
  ): Promise<{ page: Page; context: BrowserContext }> {
    const phone = params.phone.replace(/-/g, "");
    const name = params.name ?? "";
    const genderDigit = params.genderDigit ?? "1";
    const birthday8 = toBirthday8(params.birthdate ?? "", genderDigit);
    const sexClcd = toSexClcd(genderDigit);
    const isForeigner = params.isForeigner === true ? "N" : "Y";
    const formParams = { name, birthday8, phone, sexClcd };

    const { page, context } = await browserPool.newPage();
    hooks?.onPage?.(page);
    hooks?.setStep?.("mpost.sktelecom.com 접속 중");

    // ── dialog 이벤트 핸들러 ────────────────────────────────────────────────
    let dialogMsg = "";
    page.on("dialog", async (dialog) => {
      const msg = dialog.message();
      logger.info({ msg }, "SKT mpost: dialog");
      dialogMsg = msg;
      await dialog.accept();
    });

    // ── 페이지 로드 ────────────────────────────────────────────────────────
    try {
      await page.goto(SKT_MPOST_URL, { timeout: NAV_TIMEOUT, waitUntil: "domcontentloaded" });
    } catch (e) {
      await context.close().catch(() => {});
      throw new SktMpostError(`페이지 로드 실패: ${e}`, "PAGE_ERROR");
    }

    // 고정 sleep 대신 실제 DOM 대기
    await page
      .waitForSelector("#divSmsCertify", { state: "visible", timeout: DOM_TIMEOUT })
      .catch(async () => {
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

    // ── 폼 입력 (성명 / 내외국인 / 생년월일 / 성별 / 전화번호) ───────────────
    await page.fill("#divSmsCertify #name", name);
    await page.selectOption("#divSmsCertify #frnYn", isForeigner).catch(() => {});
    await page.fill("#divSmsCertify #ssnoFronBrdt", birthday8);

    if (sexClcd === "1") {
      await page
        .check("#radioMen1")
        .catch(() => page.click("label[for='radioMen1']", { force: true }).catch(() => {}));
    } else {
      await page
        .check("#radioGirl1")
        .catch(() => page.click("label[for='radioGirl1']", { force: true }).catch(() => {}));
    }
    await page
      .evaluate((v) => {
        const el = document.getElementById("sexClcd") as HTMLInputElement | null;
        if (el) el.value = v;
      }, sexClcd)
      .catch(() => {});

    await page.fill("#divSmsCertify #celpNum", phone);

    // ── 전체 동의 ──────────────────────────────────────────────────────────
    hooks?.setStep?.("약관 동의");
    await clickAgreeAll(page);

    // 체크 결과 대기 (50ms 간격, 최대 1초)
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
          .evaluate(
            (cid) => !(document.getElementById(cid) as HTMLInputElement | null)?.checked,
            id,
          )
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

    // ── 캡차 해결 루프 ────────────────────────────────────────────────────
    // 솔버 순서: GROQ(1~2회) → Gemini(3~4회) → OpenAI(5~6회)
    let otpSent = false;
    let currentSolver: CaptchaSolver = "groq";
    let captchaMismatchCount = 0;

    for (let attempt = 1; attempt <= MAX_CAPTCHA_TRIES; attempt++) {
      hooks?.setStep?.(`캡차 해결 중 (${attempt}/${MAX_CAPTCHA_TRIES}, solver=${currentSolver})`);

      // 1회차 제외: 캡차 이미지 새로고침 + 실제 로드 대기
      if (attempt > 1) {
        await reloadCaptchaAndWait(page);
        // 캡차 실패 후 폼 필드가 초기화됐을 수 있으므로 확인 후 재입력
        await refillFormIfCleared(page, formParams);
        // 약관도 재확인
        const stillAgreed = await areTermsChecked(page);
        if (!stillAgreed) {
          await clickAgreeAll(page);
          await sleep(200);
        }
      }

      // ── 캡차 이미지 캡처 → Vision AI 풀기 ─────────────────────────────
      let captchaText = "";
      try {
        const captchaEl = page.locator("#imgCaptchaS");
        await captchaEl.waitFor({ state: "visible", timeout: 8_000 });
        const imgBuffer = await captchaEl.screenshot({ type: "png" });

        // 디버그 로그: base64 앞 200자만 기록 (전체 로그 폭발 방지)
        logger.debug(
          { attempt, solver: currentSolver, b64Prefix: imgBuffer.toString("base64").slice(0, 200) },
          "SKT mpost: 캡차 이미지 캡처",
        );

        captchaText = await solveCaptcha(imgBuffer, currentSolver);
        logger.info({ attempt, solver: currentSolver, captchaText }, "SKT mpost: 캡차 인식 결과");
      } catch (e) {
        logger.warn(
          { attempt, solver: currentSolver, err: String(e) },
          "SKT mpost: 캡차 인식 실패",
        );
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

      // ── 캡차 입력 ─────────────────────────────────────────────────────
      // 1순위: visible input[name='iptCaptchaS'] 직접 fill
      // 2순위: role=textbox name='보안문자'
      // 3순위: JS evaluate로 value 강제 설정
      let captchaFilled = false;

      const captchaInput = page
        .locator("#divSmsCertify input[name='iptCaptchaS']")
        .filter({ visible: true })
        .first();
      if ((await captchaInput.count().catch(() => 0)) > 0) {
        await captchaInput.fill(captchaText);
        captchaFilled = true;
      } else {
        const byRole = page.getByRole("textbox", { name: "보안문자" });
        if ((await byRole.count().catch(() => 0)) > 0) {
          await byRole.first().fill(captchaText);
          captchaFilled = true;
        }
      }

      if (!captchaFilled) {
        await page.evaluate((text) => {
          const candidates = Array.from(
            document.querySelectorAll<HTMLInputElement>(
              "#divSmsCertify input[name='iptCaptchaS']",
            ),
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

      // ── 입력값 실제 세팅 여부 검증 ────────────────────────────────────
      const actualValue = await page
        .evaluate(() => {
          const candidates = Array.from(
            document.querySelectorAll<HTMLInputElement>(
              "#divSmsCertify input[name='iptCaptchaS']",
            ),
          );
          const target = candidates.find(
            (el) => el.type !== "hidden" && el.offsetParent !== null,
          );
          return target?.value?.trim() ?? "";
        })
        .catch(() => "");

      if (!actualValue) {
        logger.warn({ attempt, captchaText }, "SKT mpost: 캡차 입력 후 value 비어있음");
        continue;
      }
      if (actualValue !== captchaText) {
        logger.warn(
          { attempt, captchaText, actualValue },
          "SKT mpost: 캡차 입력값 불일치 — JS fallback 재시도",
        );
        // JS evaluate로 강제 재설정
        await page.evaluate((text) => {
          const candidates = Array.from(
            document.querySelectorAll<HTMLInputElement>(
              "#divSmsCertify input[name='iptCaptchaS']",
            ),
          );
          const target =
            candidates.find((el) => el.type !== "hidden" && el.offsetParent !== null) ??
            candidates[0];
          if (!target) return;
          target.value = text;
          target.dispatchEvent(new Event("input", { bubbles: true }));
          target.dispatchEvent(new Event("change", { bubbles: true }));
        }, captchaText);
      }

      // ── 제출 전 불변식 검증 ───────────────────────────────────────────
      const preSubmit = await page
        .evaluate((ids) => {
          const agreed = ids.every(
            (id) => (document.getElementById(id) as HTMLInputElement | null)?.checked,
          );
          const captcha = Array.from(
            document.querySelectorAll<HTMLInputElement>(
              "#divSmsCertify input[name='iptCaptchaS']",
            ),
          ).find((el) => el.type !== "hidden" && el.offsetParent !== null);
          return { agreed, captchaValue: (captcha?.value ?? "").trim() };
        }, SKT_REQUIRED_CHECKS)
        .catch(() => ({ agreed: false, captchaValue: "" }));

      if (!preSubmit.agreed) {
        logger.warn({ attempt }, "SKT mpost: 필수 약관 미동의 — 재시도");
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

      logger.info(
        { attempt, solver: currentSolver, captchaText, captchaValue: preSubmit.captchaValue },
        "SKT mpost: 제출 전 검증 통과",
      );

      // ── OTP 요청 AJAX 응답 캡처 ──────────────────────────────────────
      let ajaxResult: Record<string, unknown> | null = null;
      let routeHandled = false;
      const routeHandler = async (route: import("playwright").Route) => {
        if (routeHandled) {
          await route.continue().catch(() => {});
          return;
        }
        routeHandled = true;
        try {
          const res = await route.fetch();
          const body = await res.text();
          try {
            ajaxResult = JSON.parse(body) as Record<string, unknown>;
          } catch {
            ajaxResult = { raw: body };
          }
          logger.info({ ajaxResult }, "SKT mpost: OTP 요청 AJAX 응답");
          await route.fulfill({ response: res, body });
        } catch {
          await route.continue().catch(() => {});
        }
      };
      await page.route("**/logIn/*.ajax", routeHandler);

      hooks?.setStep?.("인증요청 중");
      dialogMsg = "";

      // 인증요청 클릭
      await clickRequestOtp(page);

      // 300ms 후 OTP 타이머가 아직 없으면 fnSmsReq 직접 호출
      await sleep(300);
      const earlyOtpActive = await page
        .evaluate(() => {
          const timer = document.getElementById("timer");
          const ctifNo = document.getElementById("ctifNo") as HTMLInputElement | null;
          return (
            (!!timer?.textContent?.trim()) ||
            (!!ctifNo && !ctifNo.disabled && ctifNo.offsetParent !== null)
          );
        })
        .catch(() => false);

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

      // ── 결과 대기 (최대 15초, 150ms 폴링) ────────────────────────────
      let captchaMismatch = false;
      const deadline = Date.now() + 15_000;

      while (Date.now() < deadline) {
        await sleep(150);

        // ── 네이티브 dialog ────────────────────────────────────────────
        if (dialogMsg) {
          const msg = dialogMsg;
          dialogMsg = "";
          logger.warn(
            { attempt, solver: currentSolver, msg },
            "SKT mpost: 인증요청 dialog",
          );

          const isCaptchaMismatch =
            msg.includes("이미지에 나오는 문자와 입력한 문자가 불일치") ||
            msg.includes("보안문자") ||
            msg.includes("자동입력") ||
            msg.includes("captcha");

          if (isCaptchaMismatch) {
            // 네이티브 dialog는 dialog.accept()로 이미 닫혔음
            captchaMismatch = true;
          } else {
            await page.unroute("**/logIn/*.ajax", routeHandler).catch(() => {});
            await context.close().catch(() => {});
            throw classifyMsg(msg);
          }
          break;
        }

        // ── HTML 커스텀 팝업 ───────────────────────────────────────────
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
          logger.warn(
            { attempt, solver: currentSolver },
            "SKT mpost: HTML 팝업 캡차 불일치 — 확인 클릭 후 재시도",
          );
          await dismissMismatchPopup(page);
          captchaMismatch = true;
          break;
        }

        // ── OTP 타이머 시작 ────────────────────────────────────────────
        const timerActive = await page
          .evaluate(() => {
            const timer = document.getElementById("timer");
            const ctifNo = document.getElementById("ctifNo") as HTMLInputElement | null;
            return (
              (!!timer?.textContent?.trim()) ||
              (!!ctifNo && !ctifNo.disabled && ctifNo.offsetParent !== null)
            );
          })
          .catch(() => false);

        if (timerActive) {
          logger.info({ attempt }, "SKT mpost: OTP 타이머 시작 — SMS 발송 성공");
          otpSent = true;
          await page.unroute("**/logIn/*.ajax", routeHandler).catch(() => {});
          break;
        }

        // ── AJAX 응답 처리 ────────────────────────────────────────────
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

      // ── 캡차 불일치 → 솔버 업그레이드 ────────────────────────────────
      if (captchaMismatch) {
        captchaMismatchCount++;
        logger.info(
          { attempt, captchaMismatchCount, currentSolver },
          "SKT mpost: 캡차 불일치 — 다음 attempt에서 재시도",
        );
        if (captchaMismatchCount >= 2 && currentSolver === "groq") {
          currentSolver = "gemini";
          logger.info("SKT mpost: 솔버 전환 groq → gemini");
        } else if (captchaMismatchCount >= 4 && currentSolver !== "openai") {
          currentSolver = "openai";
          logger.info("SKT mpost: 솔버 전환 → openai");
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

      await page.fill("#ctifNo", code.trim());

      let otpResult: Record<string, unknown> | null = null;
      let navigated = false;

      await page.route("**/logIn/smsCerfCertify.ajax", async (route) => {
        const res = await route.fetch();
        const body = await res.text();
        try {
          otpResult = JSON.parse(body) as Record<string, unknown>;
        } catch {
          otpResult = { raw: body };
        }
        logger.info({ otpResult }, "SKT mpost: smsCerfCertify.ajax 응답");
        await route.fulfill({ response: res, body });
      });

      const navPromise = page
        .waitForURL((url) => url.href !== otpPageUrl, { timeout: 15_000 })
        .then(() => {
          navigated = true;
        })
        .catch(() => {});

      await page.evaluate(() => {
        const w = window as unknown as Record<string, (...args: string[]) => void>;
        if (typeof w.factorSmsAuthConfNew === "function") {
          w.factorSmsAuthConfNew("frmSmsCertify", "certCheck");
        }
      });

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
        logger.info({ newUrl: page.url() }, "SKT mpost: 루프 후 페이지 이동 — 인증 성공");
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
