/**
 * SKT 통신사 본인인증 자동화
 *
 * 대상: https://auth.skt-id.co.kr/
 * T아이디 본인확인 > 이름 + 생년월일 + 휴대폰 번호 입력 → SMS OTP 발송
 *
 * NOTE: HTML 셀렉터는 SKT 페이지 업데이트 시 변경될 수 있습니다.
 */

import type { Page, BrowserContext } from "playwright";
import type { CarrierAutomation, CarrierRequestParams, RequestOtpHooks } from "./types";
import { browserPool } from "../browser-pool";
import { logger } from "../logger";

const SKT_AUTH_URL = "https://auth.skt-id.co.kr/auth2/realName.do";
const NAV_TIMEOUT = 30_000;
const ACT_TIMEOUT = 15_000;
/** 셀렉터 폴백 탐색 시 각 후보의 존재 여부를 빠르게 확인하는 짧은 타임아웃 */
const PROBE_TIMEOUT = 1_500;

export class SktCarrierError extends Error {
  constructor(
    message: string,
    public readonly code: "CAPTCHA" | "TIMEOUT" | "PAGE_CHANGED" | "FAILED",
  ) {
    super(message);
    this.name = "SktCarrierError";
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
  throw new SktCarrierError(`No matching input: ${selectorList.join(", ")}`, "PAGE_CHANGED");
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
  throw new SktCarrierError(`No matching button: ${selectorList.join(", ")}`, "PAGE_CHANGED");
}

export const sktAutomation: CarrierAutomation = {
  carrier: "skt",
  portalId: "skt_fallback",

  async requestOtp(params: CarrierRequestParams, hooks?: RequestOtpHooks) {
    const { page, context } = await browserPool.newPage();
    hooks?.onPage?.(page);

    try {
      logger.info({ carrier: "skt", phone: params.phone.slice(-4) }, "Navigating to SKT auth page");
      hooks?.setStep?.("SKT 인증 페이지 접속 중");
      await page.goto(SKT_AUTH_URL, { timeout: NAV_TIMEOUT, waitUntil: "domcontentloaded" });

      if ((await page.$(".captcha")) || (await page.$(".g-recaptcha"))) {
        throw new SktCarrierError("CAPTCHA detected on SKT auth page", "CAPTCHA");
      }

      await fillField(page, [
        "input[name='userName']",
        "input[name='custNm']",
        "#userName",
        "input[placeholder*='이름']",
      ], params.name);

      await fillField(page, [
        "input[name='birthDay']",
        "input[name='birth']",
        "#birthDay",
        "input[placeholder*='생년월일']",
      ], params.birthdate);

      await fillField(page, [
        "input[name='phoneNum']",
        "input[name='mblNum']",
        "#phoneNum",
        "input[placeholder*='휴대폰']",
        "input[placeholder*='전화번호']",
      ], params.phone);

      await clickButton(page, [
        "button:has-text('인증번호 발송')",
        "button:has-text('인증번호 전송')",
        "button[id*='send']",
        "a:has-text('인증번호 발송')",
        ".btn-send",
      ]);

      await page.waitForSelector(
        "input[name='authNum'], input[name='certNum'], #certNoInput, input[placeholder*='인증번호']",
        { timeout: 15_000 },
      ).catch(() => {
        throw new SktCarrierError("OTP input did not appear", "TIMEOUT");
      });

      logger.info({ carrier: "skt" }, "OTP dispatched");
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
      "#certNoInput",
      "input[placeholder*='인증번호']",
    ], code);

    await clickButton(page, [
      "button:has-text('확인')",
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
