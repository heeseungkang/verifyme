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
      await el.waitFor({ state: "visible", timeout: ACT_TIMEOUT });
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
      await el.waitFor({ state: "visible", timeout: ACT_TIMEOUT });
      await el.click();
      return;
    } catch {
      // try next
    }
  }
  throw new KtCarrierError(`No matching button found: ${selectorList.join(", ")}`, "PAGE_CHANGED");
}

export const ktAutomation: CarrierAutomation = {
  carrier: "kt",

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

    await page.waitForTimeout(2_000);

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
    if (errorCount > 0) {
      return false;
    }
    return true;
  },
};
