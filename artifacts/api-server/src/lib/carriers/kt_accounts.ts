/**
 * KT 계정 포털 본인인증 자동화
 *
 * 대상: KT 통합 본인인증 포털
 *
 * 모든 통신사 지원 (통신사 드롭다운 선택):
 *   kt, skt, lgu, kt_mvno, skt_mvno, lgu_mvno
 *
 * 입력 순서:
 *   1. 이름
 *   2. 주민번호 앞 6자리 (birthdate YYMMDD)
 *   3. 주민번호 뒤 1자리 (genderDigit, 기본값 "1")
 *   4. 통신사 드롭다운 선택
 *   5. 휴대폰 번호
 *   6. 모두 동의하기 체크
 *   7. 인증번호 받기 클릭 → OTP 입력란 대기
 *
 * NOTE: 셀렉터는 KT 페이지 업데이트 시 변경될 수 있습니다.
 *       페이지가 변경된 경우 CAPTCHA / PAGE_CHANGED 에러로 처리됩니다.
 */

import type { Page, BrowserContext } from "playwright";
import type { CarrierAutomation, CarrierRequestParams, CarrierCode, RequestOtpHooks } from "./types";
import { browserPool } from "../browser-pool";
import { logger } from "../logger";

const KT_ACCOUNTS_URL = "https://accounts.kt.com/identify/personal";
const NAV_TIMEOUT = 45_000;
const ACT_TIMEOUT = 10_000;

/** Maps our carrier codes to the option text shown in the dropdown. */
const CARRIER_OPTION_TEXTS: Record<CarrierCode, string[]> = {
  kt:       ["KT", "KT(전체)", "케이티"],
  skt:      ["SKT", "SK텔레콤", "SKT(전체)"],
  lgu:      ["LG U+", "LGU+", "LG유플러스"],
  kt_mvno:  ["KT알뜰폰", "KT MVNO", "KT 알뜰폰"],
  skt_mvno: ["SKT알뜰폰", "SK텔레콤알뜰폰", "SKT 알뜰폰", "SK알뜰폰"],
  lgu_mvno: ["LG U+알뜰폰", "LGU+알뜰폰", "LG U+ 알뜰폰", "LG유플러스알뜰폰"],
};

export class KtAccountsError extends Error {
  constructor(
    message: string,
    public readonly code: "CAPTCHA" | "TIMEOUT" | "PAGE_CHANGED" | "FAILED" | "CARRIER_NOT_FOUND",
  ) {
    super(message);
    this.name = "KtAccountsError";
  }
}

/** Wait for a selector from a list and return the first that appears. */
async function waitForAny(page: Page, selectors: string[], timeout = ACT_TIMEOUT): Promise<string> {
  const racePromises = selectors.map((sel) =>
    page.waitForSelector(sel, { state: "visible", timeout }).then(() => sel),
  );
  return Promise.race(racePromises).catch(() => {
    throw new KtAccountsError(
      `None of the selectors appeared within ${timeout}ms: ${selectors.join(", ")}`,
      "PAGE_CHANGED",
    );
  });
}

/** Fill a field using a prioritised selector list. */
async function fillField(page: Page, selectors: string[], value: string): Promise<void> {
  for (const sel of selectors) {
    try {
      const el = page.locator(sel).first();
      await el.waitFor({ state: "visible", timeout: ACT_TIMEOUT });
      await el.fill(value);
      return;
    } catch {
      // try next
    }
  }
  throw new KtAccountsError(
    `fillField: no matching input for selectors: ${selectors.join(", ")}`,
    "PAGE_CHANGED",
  );
}

/** Click a button/link using a prioritised selector list. */
async function clickButton(page: Page, selectors: string[]): Promise<void> {
  for (const sel of selectors) {
    try {
      const el = page.locator(sel).first();
      await el.waitFor({ state: "visible", timeout: ACT_TIMEOUT });
      await el.click();
      return;
    } catch {
      // try next
    }
  }
  throw new KtAccountsError(
    `clickButton: no matching element for selectors: ${selectors.join(", ")}`,
    "PAGE_CHANGED",
  );
}

/**
 * Select a carrier from the dropdown.
 * Tries <select> first, then styled list items.
 */
async function selectCarrier(page: Page, carrier: CarrierCode): Promise<void> {
  const targetTexts = CARRIER_OPTION_TEXTS[carrier];

  // 1. Try native <select> by option label
  const selectSelectors = [
    "select[name='telecom']",
    "select[name='carrier']",
    "select[name='mobileCarrier']",
    "select[name='telco']",
    "select[id*='telecom']",
    "select[id*='carrier']",
    "select[id*='mobile']",
    "select[id*='telco']",
    ".select-carrier select",
    ".carrier-select select",
  ];

  for (const sel of selectSelectors) {
    try {
      const el = page.locator(sel).first();
      await el.waitFor({ state: "visible", timeout: 3_000 });
      for (const text of targetTexts) {
        try {
          await el.selectOption({ label: text });
          logger.debug({ carrier, sel, text }, "Selected carrier via <select> label");
          return;
        } catch {
          // try next label
        }
        try {
          await el.selectOption({ value: text });
          return;
        } catch {
          // try next
        }
      }
    } catch {
      // try next selector
    }
  }

  // 2. Fallback: custom dropdown — click trigger, then pick list item by text
  const triggerSelectors = [
    "button[data-testid*='telecom']",
    "button[class*='telecom']",
    "button[class*='carrier']",
    ".carrier-btn",
    ".telecom-btn",
    ".select-box button",
    "[class*='carrier'] button",
    "[class*='telecom'] button",
    // Generic "통신사 선택" button
    "button:has-text('통신사')",
    "div[class*='select']:has-text('통신사')",
  ];

  for (const triggerSel of triggerSelectors) {
    try {
      const trigger = page.locator(triggerSel).first();
      await trigger.waitFor({ state: "visible", timeout: 3_000 });
      await trigger.click();
      await page.waitForTimeout(300);

      for (const text of targetTexts) {
        try {
          const item = page.locator(`li:has-text("${text}"), a:has-text("${text}"), option:has-text("${text}")`).first();
          await item.waitFor({ state: "visible", timeout: 2_000 });
          await item.click();
          logger.debug({ carrier, triggerSel, text }, "Selected carrier via custom dropdown");
          return;
        } catch {
          // try next text
        }
      }
    } catch {
      // try next trigger
    }
  }

  throw new KtAccountsError(
    `Carrier dropdown not found or option not available for carrier: ${carrier}`,
    "CARRIER_NOT_FOUND",
  );
}

/** Check the "모두 동의하기" checkbox (or each individual agreement). */
async function checkAllAgreements(page: Page): Promise<void> {
  const allAgreeSelectors = [
    "input[id*='allAgree']",
    "input[id*='all_agree']",
    "input[id*='allCheck']",
    "label:has-text('모두 동의') input",
    "label:has-text('전체 동의') input",
    "input[type='checkbox'][id*='all']",
  ];

  for (const sel of allAgreeSelectors) {
    try {
      const el = page.locator(sel).first();
      await el.waitFor({ state: "visible", timeout: ACT_TIMEOUT });
      const isChecked = await el.isChecked();
      if (!isChecked) await el.click();
      logger.debug({ sel }, "Checked all-agree checkbox");
      return;
    } catch {
      // try next
    }
  }

  // Fallback: click the label if the checkbox is hidden
  const labelSelectors = [
    "label:has-text('모두 동의하기')",
    "label:has-text('전체 동의하기')",
    "label:has-text('모두 동의')",
    "label:has-text('전체 동의')",
    "span:has-text('모두 동의하기')",
  ];
  for (const sel of labelSelectors) {
    try {
      const el = page.locator(sel).first();
      await el.waitFor({ state: "visible", timeout: 3_000 });
      await el.click();
      logger.debug({ sel }, "Clicked all-agree label");
      return;
    } catch {
      // try next
    }
  }

  logger.warn("Could not find all-agree checkbox — attempting to continue without it");
}

export const ktAccountsAutomation: CarrierAutomation = {
  carrier: "kt" as CarrierCode,

  async requestOtp(
    params: CarrierRequestParams,
    hooks?: RequestOtpHooks,
  ): Promise<{ page: Page; context: BrowserContext }> {
    const { page, context } = await browserPool.newPage();
    hooks?.onPage?.(page);
    const genderDigit = params.genderDigit ?? "1";

    try {
      logger.info(
        { carrier: params.carrier, phone: `****${params.phone.slice(-4)}` },
        "Navigating to unified carrier portal",
      );

      hooks?.setStep?.("인증 페이지 접속 중");
      await page.goto(KT_ACCOUNTS_URL, {
        timeout: NAV_TIMEOUT,
        waitUntil: "domcontentloaded",
      });

      // CAPTCHA guard
      const hasCaptcha =
        (await page.$("iframe[src*='captcha']")) ||
        (await page.$(".g-recaptcha")) ||
        (await page.$("iframe[src*='recaptcha']"));
      if (hasCaptcha) {
        throw new KtAccountsError("CAPTCHA detected on KT accounts page", "CAPTCHA");
      }

      // ------------------------------------------------------------------
      // 1. 이름 입력
      // ------------------------------------------------------------------
      hooks?.setStep?.("개인정보 입력 중");
      await fillField(page, [
        "input[name='userName']",
        "input[name='name']",
        "input[id='userName']",
        "input[id='name']",
        "input[placeholder*='이름']",
        "input[placeholder*='성명']",
        ".inp-name input",
        "[class*='name'] input",
      ], params.name);

      // ------------------------------------------------------------------
      // 2. 주민번호 앞 6자리 (birthdate: YYMMDD)
      // ------------------------------------------------------------------
      await fillField(page, [
        "input[name='jumin1']",
        "input[name='birth']",
        "input[name='birthDay']",
        "input[name='ssn1']",
        "input[name='rrn1']",
        "input[id='jumin1']",
        "input[id='birth']",
        "input[id='birthDay']",
        "input[placeholder*='생년월일']",
        "input[placeholder*='주민번호 앞']",
        "input[maxlength='6']",
      ], params.birthdate);

      // ------------------------------------------------------------------
      // 3. 주민번호 뒤 1자리 (성별 코드)
      // ------------------------------------------------------------------
      await fillField(page, [
        "input[name='jumin2']",
        "input[name='ssn2']",
        "input[name='rrn2']",
        "input[id='jumin2']",
        "input[placeholder*='뒷자리']",
        "input[maxlength='1'][type='password']",
        "input[maxlength='1'][type='text']",
      ], genderDigit);

      // ------------------------------------------------------------------
      // 4. 통신사 드롭다운 선택
      // ------------------------------------------------------------------
      hooks?.setStep?.("통신사 선택 중");
      await selectCarrier(page, params.carrier);

      // ------------------------------------------------------------------
      // 5. 휴대폰 번호 입력
      // ------------------------------------------------------------------
      await fillField(page, [
        "input[name='phoneNum']",
        "input[name='mobileNo']",
        "input[name='mobile']",
        "input[name='cellPhone']",
        "input[id='phoneNum']",
        "input[id='mobileNo']",
        "input[placeholder*='휴대폰 번호']",
        "input[placeholder*='전화번호']",
        "input[placeholder*='휴대전화']",
        "[class*='phone'] input",
        "[class*='mobile'] input",
      ], params.phone);

      // ------------------------------------------------------------------
      // 6. 모두 동의하기 체크
      // ------------------------------------------------------------------
      await checkAllAgreements(page);
      await page.waitForTimeout(300);

      // ------------------------------------------------------------------
      // 7. 인증번호 받기 클릭
      // ------------------------------------------------------------------
      hooks?.setStep?.("인증번호 요청 중");
      await clickButton(page, [
        "button:has-text('인증번호 받기')",
        "button:has-text('인증번호 발송')",
        "button:has-text('인증번호 전송')",
        "button:has-text('인증번호요청')",
        "button[id*='send']",
        "button[id*='Send']",
        "a:has-text('인증번호 받기')",
        "a:has-text('인증번호 발송')",
        ".btn-send",
        "#sendBtn",
        "[class*='send'] button",
      ]);

      // ------------------------------------------------------------------
      // 8. OTP 입력란 대기
      // ------------------------------------------------------------------
      const otpSelector = await waitForAny(page, [
        "input[name='authNum']",
        "input[name='certNum']",
        "input[name='otp']",
        "input[name='verifyNum']",
        "input[id='authNum']",
        "input[id='certNum']",
        "input[placeholder*='인증번호']",
        "input[placeholder*='인증 번호']",
        "[class*='otp'] input",
        "[class*='auth'] input[type='number']",
        "[class*='cert'] input",
      ], 20_000).catch(() => {
        throw new KtAccountsError(
          "OTP 입력란이 나타나지 않았습니다 — 인증번호 발송에 실패했을 수 있습니다",
          "TIMEOUT",
        );
      });

      logger.info({ carrier: params.carrier, otpSelector }, "OTP dispatched — awaiting user input");
      hooks?.setStep?.("인증번호 발송 완료 — OTP 입력 대기");
      return { page, context };
    } catch (err) {
      await context.close().catch(() => {});
      throw err;
    }
  },

  async confirmOtp(page: Page, code: string): Promise<boolean> {
    // Fill OTP field
    await fillField(page, [
      "input[name='authNum']",
      "input[name='certNum']",
      "input[name='otp']",
      "input[name='verifyNum']",
      "input[id='authNum']",
      "input[id='certNum']",
      "input[placeholder*='인증번호']",
      "input[placeholder*='인증 번호']",
      "[class*='otp'] input",
      "[class*='auth'] input[type='number']",
      "[class*='cert'] input",
    ], code);

    // Click confirm
    await clickButton(page, [
      "button:has-text('확인')",
      "button:has-text('인증 확인')",
      "button:has-text('인증확인')",
      "button:has-text('확인하기')",
      "button[id*='confirm']",
      "button[id*='Confirm']",
      "button[id*='verify']",
      "button[id*='Verify']",
      ".btn-confirm",
      "#confirmBtn",
      "#verifyBtn",
    ]);

    // Wait for page reaction
    await page.waitForTimeout(2_500);

    // Check for success: URL change, success text, or redirect
    const currentUrl = page.url();
    const isRedirected =
      !currentUrl.includes("/identify/personal") ||
      currentUrl.includes("/identify/complete") ||
      currentUrl.includes("/identify/success") ||
      currentUrl.includes("/identify/result");

    if (isRedirected) {
      logger.info({ url: currentUrl }, "KT accounts: verification redirected — success");
      return true;
    }

    const bodyText = await page.locator("body").innerText().catch(() => "");
    if (
      bodyText.includes("본인인증이 완료") ||
      bodyText.includes("인증이 완료") ||
      bodyText.includes("인증되었습니다") ||
      bodyText.includes("완료되었습니다") ||
      bodyText.includes("성공") ||
      bodyText.includes("인증 성공")
    ) {
      return true;
    }

    if (
      bodyText.includes("인증번호가 올바르지") ||
      bodyText.includes("인증번호를 확인") ||
      bodyText.includes("일치하지 않습니다") ||
      bodyText.includes("유효하지 않") ||
      bodyText.includes("오류")
    ) {
      return false;
    }

    // Check for visible error elements
    const errorCount = await page
      .locator(".error-msg, .err-msg, [class*='error']:visible, [class*='invalid']:visible")
      .count();
    if (errorCount > 0) return false;

    // Default: assume success if no error was detected
    return true;
  },
};
