/**
 * KT 통신사 본인인증 자동화
 *
 * 대상: https://hauth.kt.com/auth/realName/input
 * 본인인증 > 이름 + 주민등록번호 앞 6자리 + 휴대폰 번호 입력 → SMS 발송 → 인증번호 확인
 *
 * NOTE: HTML 셀렉터는 KT 페이지 업데이트 시 변경될 수 있습니다.
 *       CAPTCHA가 감지되면 CaptchaError를 던집니다.
 */

import type { Page, BrowserContext } from "playwright";
import type { CarrierAutomation, CarrierRequestParams, RequestOtpHooks } from "./types";
import { browserPool } from "../browser-pool";
import { logger } from "../logger";

const KT_AUTH_URL = "https://hauth.kt.com/auth/realName/input";
const NAV_TIMEOUT = 30_000;
const ACT_TIMEOUT = 15_000;
/** 셀렉터 폴백 탐색 시 각 후보의 존재 여부를 빠르게 확인하는 짧은 타임아웃 */
const PROBE_TIMEOUT = 1_500;
/** confirmOtp 이벤트 기반 대기 최대 시간 */
const CONFIRM_TIMEOUT = 10_000;

export class KtCarrierError extends Error {
  constructor(
    message: string,
    public readonly code: "CAPTCHA" | "TIMEOUT" | "PAGE_CHANGED" | "FAILED",
  ) {
    super(message);
    this.name = "KtCarrierError";
  }
}

async function fillField(page: Page, selectorList: string[], value: string): Promise<void> {
  for (const sel of selectorList) {
    try {
      const el = page.locator(sel).first();
      await el.waitFor({ state: "visible", timeout: PROBE_TIMEOUT });
      await el.fill(value);
      return;
    } catch {
      // try next selector
    }
  }
  throw new KtCarrierError(`No matching input found for selectors: ${selectorList.join(", ")}`, "PAGE_CHANGED");
}

async function clickButton(page: Page, selectorList: string[]): Promise<void> {
  for (const sel of selectorList) {
    try {
      const el = page.locator(sel).first();
      await el.waitFor({ state: "visible", timeout: PROBE_TIMEOUT });
      await el.click();
      return;
    } catch {
      // try next
    }
  }
  throw new KtCarrierError(`No matching button found: ${selectorList.join(", ")}`, "PAGE_CHANGED");
}

/**
 * 확인 버튼 클릭 후 성공/실패 신호를 이벤트 기반으로 대기한다.
 * 최대 CONFIRM_TIMEOUT(10초) 내에 결과가 나타나면 즉시 반환하고,
 * 타임아웃 시에는 true를 반환(기존 동작 유지).
 */
async function waitForConfirmResult(page: Page): Promise<boolean> {
  type Signal = "success" | "failure" | "timeout";

  const result = await Promise.race<Signal>([
    page
      .waitForFunction(
        /* browser-context string — avoids dom-lib TS errors */
        `() => {
          const t = document.body ? document.body.innerText : "";
          return t.includes("본인인증이 완료") || t.includes("인증이 완료") ||
                 t.includes("인증되었습니다") || t.includes("완료되었습니다");
        }`,
        undefined,
        { timeout: CONFIRM_TIMEOUT },
      )
      .then(() => "success" as Signal)
      .catch(() => "timeout" as Signal),

    page
      .waitForFunction(
        /* browser-context string — avoids dom-lib TS errors */
        `() => {
          const t = document.body ? document.body.innerText : "";
          const hasErrText = t.includes("인증번호가 올바르지") ||
                             t.includes("인증번호를 확인") ||
                             t.includes("일치하지 않습니다");
          const hasErrEl = !!document.querySelector(".error-msg, .err-msg, [class*='error']");
          return hasErrText || hasErrEl;
        }`,
        undefined,
        { timeout: CONFIRM_TIMEOUT },
      )
      .then(() => "failure" as Signal)
      .catch(() => "timeout" as Signal),
  ]);

  if (result === "success") return true;
  if (result === "failure") return false;

  // 타임아웃: 현재 DOM을 마지막으로 한 번 확인
  const bodyText = await page.locator("body").innerText().catch(() => "");
  if (
    bodyText.includes("본인인증이 완료") ||
    bodyText.includes("인증이 완료") ||
    bodyText.includes("인증되었습니다") ||
    bodyText.includes("완료되었습니다")
  ) {
    return true;
  }
  if (
    bodyText.includes("인증번호가 올바르지") ||
    bodyText.includes("인증번호를 확인") ||
    bodyText.includes("일치하지 않습니다")
  ) {
    return false;
  }
  const errorCount = await page.locator(".error-msg, .err-msg, [class*='error']").count();
  if (errorCount > 0) return false;

  return true;
}

export const ktAutomation: CarrierAutomation = {
  carrier: "kt",
  portalId: "kt_fallback",

  async requestOtp(params: CarrierRequestParams, hooks?: RequestOtpHooks) {
    const { page, context } = await browserPool.newPage();
    hooks?.onPage?.(page);

    try {
      logger.info({ carrier: "kt", phone: params.phone.slice(-4) }, "Navigating to KT auth page");
      hooks?.setStep?.("KT 인증 페이지 접속 중");
      await page.goto(KT_AUTH_URL, { timeout: NAV_TIMEOUT, waitUntil: "domcontentloaded" });

      if ((await page.$("iframe[src*='captcha']")) || (await page.$(".g-recaptcha"))) {
        throw new KtCarrierError("CAPTCHA detected on KT auth page", "CAPTCHA");
      }

      await fillField(page, [
        "input[name='userName']",
        "input[placeholder*='이름']",
        "#userName",
        ".inp-name input",
      ], params.name);

      const [yy, mm, dd] = [
        params.birthdate.slice(0, 2),
        params.birthdate.slice(2, 4),
        params.birthdate.slice(4, 6),
      ];

      try {
        await fillField(page, ["input[name='birthDay']", "#birthDay", "input[placeholder*='생년월일']"], `${yy}${mm}${dd}`);
      } catch {
        await fillField(page, ["input[name='birth1']", "#birth1"], yy + mm);
        await fillField(page, ["input[name='birth2']", "#birth2"], dd);
      }

      await fillField(page, [
        "input[name='phoneNum']",
        "input[name='mobileNo']",
        "#phoneNum",
        "input[placeholder*='휴대폰']",
      ], params.phone);

      await clickButton(page, [
        "button[id*='send']",
        "button:has-text('인증번호 발송')",
        "button:has-text('인증번호 전송')",
        "a:has-text('인증번호 발송')",
        ".btn-send",
        "#sendBtn",
      ]);

      await page.waitForSelector(
        "input[name='authNum'], input[name='certNum'], #authNum, input[placeholder*='인증번호']",
        { timeout: 15_000 },
      ).catch(() => {
        throw new KtCarrierError("OTP input field did not appear after send", "TIMEOUT");
      });

      logger.info({ carrier: "kt" }, "OTP dispatched, awaiting user input");
      return { page, context };
    } catch (err) {
      await context.close().catch(() => {});
      throw err;
    }
  },

  async confirmOtp(page: Page, code: string) {
    await fillField(page, [
      "input[name='authNum']",
      "input[name='certNum']",
      "#authNum",
      "input[placeholder*='인증번호']",
    ], code);

    await clickButton(page, [
      "button:has-text('확인')",
      "button[id*='confirm']",
      "button[id*='verify']",
      ".btn-confirm",
      "#confirmBtn",
    ]);

    return waitForConfirmResult(page);
  },
};
