/**
 * LG U+ 통신사 본인인증 자동화
 *
 * 대상: https://www.lguplus.com/ → 본인확인 페이지
 * 이름 + 생년월일 + 휴대폰 번호 입력 → SMS OTP 발송
 *
 * NOTE: HTML 셀렉터는 LGU+ 페이지 업데이트 시 변경될 수 있습니다.
 */

import type { Page, BrowserContext } from "playwright";
import type { CarrierAutomation, CarrierRequestParams, RequestOtpHooks } from "./types";
import { browserPool } from "../browser-pool";
import { logger } from "../logger";

const LGU_AUTH_URL = "https://www.lguplus.com/membership/id-cert";
const NAV_TIMEOUT = 30_000;
const ACT_TIMEOUT = 15_000;
/** 셀렉터 폴백 탐색 시 각 후보의 존재 여부를 빠르게 확인하는 짧은 타임아웃 */
const PROBE_TIMEOUT = 1_500;

export class LguCarrierError extends Error {
  constructor(
    message: string,
    public readonly code: "CAPTCHA" | "TIMEOUT" | "PAGE_CHANGED" | "FAILED",
  ) {
    super(message);
    this.name = "LguCarrierError";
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
      // try next
    }
  }
  throw new LguCarrierError(`No matching input: ${selectorList.join(", ")}`, "PAGE_CHANGED");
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
  throw new LguCarrierError(`No matching button: ${selectorList.join(", ")}`, "PAGE_CHANGED");
}

export const lguAutomation: CarrierAutomation = {
  carrier: "lgu",
  portalId: "lgu_fallback",

  async requestOtp(params: CarrierRequestParams, hooks?: RequestOtpHooks) {
    const { page, context } = await browserPool.newPage();
    hooks?.onPage?.(page);

    try {
      logger.info({ carrier: "lgu", phone: params.phone.slice(-4) }, "Navigating to LGU+ auth page");
      hooks?.setStep?.("LGU+ 인증 페이지 접속 중");
      await page.goto(LGU_AUTH_URL, { timeout: NAV_TIMEOUT, waitUntil: "domcontentloaded" });

      if ((await page.$(".g-recaptcha")) || (await page.$("[class*='captcha']"))) {
        throw new LguCarrierError("CAPTCHA detected on LGU+ auth page", "CAPTCHA");
      }

      await fillField(page, [
        "input[name='custNm']",
        "input[name='userName']",
        "#custNm",
        "input[placeholder*='이름']",
      ], params.name);

      await fillField(page, [
        "input[name='birthDt']",
        "input[name='birth']",
        "#birthDt",
        "input[placeholder*='생년월일']",
      ], params.birthdate);

      await fillField(page, [
        "input[name='mblNum']",
        "input[name='phoneNum']",
        "#mblNum",
        "input[placeholder*='휴대폰']",
        "input[placeholder*='전화번호']",
      ], params.phone);

      await clickButton(page, [
        "button:has-text('인증번호 발송')",
        "button:has-text('인증번호 전송')",
        "button:has-text('SMS 인증')",
        "button[id*='send']",
        ".send-btn",
        ".btn-send",
      ]);

      await page.waitForSelector(
        "input[name='authNo'], input[name='certNo'], input[placeholder*='인증번호'], #authNo",
        { timeout: 15_000 },
      ).catch(() => {
        throw new LguCarrierError("OTP input did not appear", "TIMEOUT");
      });

      logger.info({ carrier: "lgu" }, "OTP dispatched");
      return { page, context };
    } catch (err) {
      await context.close().catch(() => {});
      throw err;
    }
  },

  async confirmOtp(page: Page, code: string) {
    await fillField(page, [
      "input[name='authNo']",
      "input[name='certNo']",
      "#authNo",
      "input[placeholder*='인증번호']",
    ], code);

    await clickButton(page, [
      "button:has-text('확인')",
      "button:has-text('인증 확인')",
      "button[id*='confirm']",
      ".btn-confirm",
    ]);

    await page.waitForTimeout(2_000);
    const body = await page.locator("body").innerText().catch(() => "");
    if (body.includes("본인인증이 완료") || body.includes("인증 완료") || body.includes("완료되었습니다")) {
      return true;
    }
    if (body.includes("올바르지 않") || body.includes("일치하지 않") || body.includes("다시 입력")) {
      return false;
    }
    const errCount = await page.locator(".error, .err-msg, [class*='error']").count();
    return errCount === 0;
  },
};
