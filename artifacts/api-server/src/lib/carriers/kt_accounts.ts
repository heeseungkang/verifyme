/**
 * KT 계정 포털 본인인증 자동화
 *
 * 대상: KT 통합 본인인증 포털 (accounts.kt.com/identify/personal)
 *
 * 모든 통신사 지원 (통신사 드롭다운 선택):
 *   kt, skt, lgu, kt_mvno, skt_mvno, lgu_mvno
 *
 * 입력 순서 (현재 페이지 DOM 기준):
 *   1. 이름        → input[name='name']
 *   2. 주민등록번호 → input[name='rrn']  (단일 통합 필드: "YYMMDD-G" 형식)
 *   3. 통신사       → hidden select (KTF/SKT/LGT/KTM/SKM/LGM)
 *   4. 휴대폰 번호  → input[name='phoneNumber']
 *   5. 모두 동의하기 체크
 *   6. 인증번호 받기 클릭 → OTP 입력란 대기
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
const ACT_TIMEOUT = 5_000;   // Per-selector probe timeout — keep short for fast fallthrough
const FILL_TIMEOUT = 8_000;  // Timeout for fields we know should exist

/** Maps our carrier codes to the option text shown in the dropdown. */
const CARRIER_OPTION_TEXTS: Record<CarrierCode, string[]> = {
  kt:       ["KT", "KT(전체)", "케이티"],
  skt:      ["SKT", "SK텔레콤", "SKT(전체)", "SKT 알뜰폰"],
  lgu:      ["LG U+", "LGU+", "LG유플러스"],
  kt_mvno:  ["KT 알뜰폰", "KT알뜰폰", "KT MVNO"],
  skt_mvno: ["SKT 알뜰폰", "SKT알뜰폰", "SK텔레콤알뜰폰", "SK알뜰폰"],
  lgu_mvno: ["LG U+ 알뜰폰", "LGU+알뜰폰", "LG U+알뜰폰", "LG유플러스알뜰폰"],
};

/**
 * Native <select> option values for the KT portal carrier dropdown.
 * Confirmed from live DOM: select.hidden with options KTF/SKT/LGT/KTM/SKM/LGM.
 */
const CARRIER_VALUES: Record<CarrierCode, string> = {
  kt:       "KTF",
  skt:      "SKT",
  lgu:      "LGT",
  kt_mvno:  "KTM",
  skt_mvno: "SKM",
  lgu_mvno: "LGM",
};

export class KtAccountsError extends Error {
  constructor(
    message: string,
    public readonly code: "CAPTCHA" | "TIMEOUT" | "PAGE_CHANGED" | "FAILED" | "CARRIER_NOT_FOUND" | "PORTAL_ERROR",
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

/** Known KT error-modal substrings → surfaced as PORTAL_ERROR with the real text. */
const KT_ERROR_PATTERNS = [
  "오류가 발생",
  "차단된 상태",
  "차단되었",
  "일치하지 않",
  "정보가 올바르지",
  "다시 시도",
  "초과",
  "인증에 실패",
  "본인인증이 차단",
  // KT 포털이 reCAPTCHA 실패 / 일시 장애 시 표시하는 메시지
  "일시적인 장애",
  "원하시는 화면으로 이동",
  "인증번호 요청 중 오류",
  "다른 인증 방법",
  "잠시 후 다시",
];

type OtpOutcome =
  | { kind: "otp"; selector: string }
  | { kind: "error"; message: string }
  | { kind: "timeout" };

/**
 * Poll for either the OTP input field OR a KT error modal, whichever appears
 * first. Returns the actual on-screen Korean error text when KT surfaces one
 * (e.g. reCAPTCHA failure, "한국모바일인증 차단", RRN mismatch) so the caller
 * can show a meaningful message instead of a generic timeout.
 */
async function waitForOtpOrError(
  page: Page,
  otpSelectors: string[],
  timeout: number,
): Promise<OtpOutcome> {
  const deadline = Date.now() + timeout;
  const joined = otpSelectors.join(",");

  const checkOnce = async () =>
    page
      .evaluate(
        ({ sel, patterns }) => {
          // OTP field present & visible?
          const otp = Array.from(document.querySelectorAll<HTMLElement>(sel)).find(
            (el) => el.offsetParent !== null || el.getClientRects().length > 0,
          );
          if (otp) return { kind: "otp" as const };

          // Visible error text anywhere on the page (modals included)?
          const text = (document.body?.innerText || "").replace(/\s+/g, " ");
          const hit = patterns.find((p: string) => text.includes(p));
          if (hit) {
            // Pull the sentence around the matched keyword for a clean message.
            const idx = text.indexOf(hit);
            const start = Math.max(0, idx - 40);
            const snippet = text.slice(start, idx + 60).trim();
            return { kind: "error" as const, message: snippet };
          }
          return { kind: "none" as const };
        },
        { sel: joined, patterns: KT_ERROR_PATTERNS },
      )
      .catch(() => ({ kind: "none" as const }));

  while (Date.now() < deadline) {
    const result = await checkOnce();

    if (result.kind === "otp") {
      return { kind: "otp", selector: joined };
    }
    if (result.kind === "error") {
      // 일부 오류 문구는 실제 실패가 아니라 KT 포털이 화면을 전환하는 동안
      // 잠깐 노출되는 안내/토스트 문구일 수 있다 — 이 경우 인증번호 SMS는
      // 이미 정상 발송됐는데도 즉시 실패로 오판하게 된다. 곧바로 실패
      // 처리하지 않고 최대 3초간 OTP 입력란이 뒤이어 나타나는지 재확인한다.
      const graceDeadline = Date.now() + 3_000;
      let lastError = result;
      while (Date.now() < graceDeadline) {
        await page.waitForTimeout(400);
        const recheck = await checkOnce();
        if (recheck.kind === "otp") {
          return { kind: "otp", selector: joined };
        }
        if (recheck.kind === "error") {
          lastError = recheck;
        }
      }
      return { kind: "error", message: lastError.message };
    }
    await page.waitForTimeout(400);
  }
  return { kind: "timeout" };
}

/** Fill a field using a prioritised selector list. */
async function fillField(
  page: Page,
  selectors: string[],
  value: string,
  timeout = ACT_TIMEOUT,
): Promise<void> {
  for (const sel of selectors) {
    try {
      const el = page.locator(sel).first();
      await el.waitFor({ state: "visible", timeout });
      await el.fill(value);
      return;
    } catch {
      // try next
    }
  }

  // Diagnostic: log page state so we can identify correct selectors on the next run
  const diagUrl = page.url();
  const diagInputs = await page
    .evaluate(() =>
      Array.from(document.querySelectorAll("input, textarea, select")).map((el) => {
        const e = el as HTMLInputElement;
        return {
          tag: el.tagName.toLowerCase(),
          name: e.name ?? null,
          id: e.id ?? null,
          type: (e as HTMLInputElement).type ?? null,
          placeholder: e.placeholder?.slice(0, 60) ?? null,
          cls: e.className?.slice(0, 80) ?? null,
          visible: (e as HTMLElement).offsetParent !== null || e.getClientRects().length > 0,
        };
      }),
    )
    .catch(() => []);
  logger.error(
    { pageUrl: diagUrl, inputs: diagInputs, selectors },
    "fillField: all selectors exhausted — page inputs diagnostic",
  );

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
 * Select a carrier from the KT portal dropdown.
 *
 * The page uses a hidden native <select> (class="hidden") backed by a React
 * custom dropdown component. Strategy:
 *   1. Set the native select value via page.evaluate (bypasses visibility) and
 *      dispatch synthetic events — the fastest path when React listens to DOM.
 *      After setting, verify the visible trigger text updated; if not, the React
 *      component ignored the event and we skip straight to the click fallback.
 *   2. Click the visible custom dropdown trigger and pick the option by text.
 *      Option items are searched in priority order:
 *        a. `div[id^='carrier-option']` — confirmed KT portal DOM pattern
 *        b. `[id*='carrier-option'] div` — inner div variant (Playwright recording)
 *        c. `li`, `[role='option']`, `a` — generic fallbacks
 */
async function selectCarrier(page: Page, carrier: CarrierCode): Promise<void> {
  const nativeValue = CARRIER_VALUES[carrier];
  const targetTexts = CARRIER_OPTION_TEXTS[carrier];

  // 1. Set value on the hidden native <select> via evaluate
  const nativeOk = await page.evaluate(
    ({ v, ts }) => {
      const sel = document.querySelector("select") as HTMLSelectElement | null;
      if (!sel) return false;
      // Try by value
      if (sel.querySelector(`option[value="${v}"]`)) {
        sel.value = v;
      } else {
        // Try by option text
        for (const opt of Array.from(sel.options)) {
          if (ts.some((t: string) => opt.text.includes(t) || t.includes(opt.text.trim()))) {
            sel.value = opt.value;
            break;
          }
        }
      }
      if (!sel.value) return false;
      sel.dispatchEvent(new Event("change", { bubbles: true }));
      sel.dispatchEvent(new Event("input", { bubbles: true }));
      return true;
    },
    { v: nativeValue, ts: targetTexts },
  );

  if (nativeOk) {
    // Brief wait for the React component to re-render after the event
    await page.waitForTimeout(500);

    // Verify the visible dropdown trigger text actually reflects the selection.
    // If React did not consume the synthetic event, the displayed text stays on
    // the default (e.g. "KT") while we wanted "KT 알뜰폰". In that case fall
    // through to the click-based path instead of silently submitting the wrong
    // carrier.
    const displayUpdated = await page.evaluate(
      ({ ts }) => {
        // Look for any visible combobox / trigger element that shows the
        // currently selected carrier text.
        const candidates = document.querySelectorAll<HTMLElement>(
          "[role='combobox'], [aria-haspopup='listbox'], [aria-haspopup='true']",
        );
        for (const el of candidates) {
          const text = (el.textContent ?? "").trim();
          if (ts.some((t: string) => text.includes(t))) return true;
        }
        return false;
      },
      { ts: targetTexts },
    );

    if (displayUpdated) {
      logger.debug({ carrier, nativeValue }, "Selected carrier via hidden native <select> (display verified)");
      return;
    }
    logger.debug(
      { carrier, nativeValue },
      "Native <select> set but display not updated — falling through to click flow",
    );
  }

  // 2. Fallback: click the visible custom dropdown trigger, then pick the option.
  const triggerSelectors = [
    "[role='combobox'][aria-label*='통신사']",
    "[role='combobox']",
    "[aria-haspopup='listbox']",
    "[aria-haspopup='true']",
    "button[class*='select']",
    "[class*='carrier'] button",
    "[class*='telecom'] button",
    "button:has-text('KT')",
    "button:has-text('통신사')",
    "div[class*='select']:has-text('KT')",
  ];

  for (const triggerSel of triggerSelectors) {
    try {
      await page.locator(triggerSel).first().click({ timeout: 2_000 });
      await page.waitForTimeout(400);

      for (const text of targetTexts) {
        try {
          // Priority 1: KT portal's id-based custom div options
          //   Playwright recording: locator('#carrier-option-3 div').filter({ hasText: /^KT 알뜰폰$/ })
          const idBasedItem = page
            .locator(`div[id^='carrier-option'] div, [id*='carrier-option'] div`)
            .filter({ hasText: new RegExp(`^${text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`) })
            .first();
          const idBasedVisible = await idBasedItem
            .waitFor({ state: "visible", timeout: 1_500 })
            .then(() => true)
            .catch(() => false);
          if (idBasedVisible) {
            await idBasedItem.click();
            logger.debug({ carrier, triggerSel, text }, "Selected carrier via id-based div option");
            return;
          }

          // Priority 2: Generic option elements (li, [role='option'], a)
          const genericItem = page
            .locator(`li:has-text("${text}"), [role='option']:has-text("${text}"), a:has-text("${text}")`)
            .first();
          const genericVisible = await genericItem
            .waitFor({ state: "visible", timeout: 1_500 })
            .then(() => true)
            .catch(() => false);
          if (genericVisible) {
            await genericItem.click();
            logger.debug({ carrier, triggerSel, text }, "Selected carrier via generic option element");
            return;
          }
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

/**
 * Click an element by matching its visible text content.
 * Uses page.evaluate() — no timeout, instant DOM traversal.
 * Returns true if an element was found and clicked.
 */
async function clickByText(page: Page, texts: string[], tags = "button,label,div,span,a,li,p"): Promise<boolean> {
  return page.evaluate(
    ({ texts, tags }) => {
      const candidates = document.querySelectorAll<HTMLElement>(tags);
      for (const el of candidates) {
        const t = el.innerText?.trim() ?? "";
        if (texts.some((target) => t === target || t.startsWith(target))) {
          el.click();
          return true;
        }
      }
      return false;
    },
    { texts, tags },
  );
}

/**
 * Accept the required agreements.
 *
 * The KT portal renders each agreement (including "모두 동의하기") as a custom
 * `<button>` exposing `aria-checked`, NOT a native checkbox and NOT the wrapping
 * `<div>`. A plain text-match click lands on the outer `<div>` and does nothing,
 * so the required consents stay unaccepted and the "인증번호 받기" submit button
 * remains disabled (symptom: OTP field never appears → timeout). We therefore
 * click the actual button toggle and verify aria-checked flips to "true".
 */
async function checkAllAgreements(page: Page): Promise<void> {
  // Primary: click the real "모두 동의하기" <button> toggle (cascades to all rows).
  // Retry with verification: under the proxy the page hydrates slowly, so an early
  // click can land before React attaches the onClick handler (no-op). We re-click
  // until aria-checked flips to "true".
  const allBtn = page.locator("button").filter({ hasText: /^모두 동의하기/ }).first();
  for (let attempt = 0; attempt < 6; attempt++) {
    try {
      await allBtn.waitFor({ state: "visible", timeout: 3_000 });
      if ((await allBtn.getAttribute("aria-checked")) === "true") {
        logger.debug({ attempt }, "모두 동의하기 already checked");
        return;
      }
      await allBtn.click({ timeout: 3_000 });
      await page.waitForTimeout(500);
      if ((await allBtn.getAttribute("aria-checked").catch(() => null)) === "true") {
        logger.debug({ attempt }, "Checked 모두 동의하기 (button toggle)");
        return;
      }
    } catch {
      // element not ready / transient — wait and retry
    }
    await page.waitForTimeout(700);
  }

  // Fallback 1: click each required (필수) agreement <button> individually (with verify).
  // Only returns on success — if any button is still unchecked after all attempts,
  // fall through to the legacy fallbacks rather than proceeding to a disabled submit.
  try {
    const reqBtns = page.locator("button").filter({ hasText: /^\(필수\)/ });
    const count = await reqBtns.count();
    if (count > 0) {
      let clickedCount = 0;
      for (let i = 0; i < count; i++) {
        const b = reqBtns.nth(i);
        for (let attempt = 0; attempt < 3; attempt++) {
          if ((await b.getAttribute("aria-checked").catch(() => null)) === "true") break;
          await b.click({ timeout: 2_000 }).catch(() => {});
          await page.waitForTimeout(300);
          clickedCount++;
        }
      }
      // Verify all required buttons are now checked before committing to return
      let allChecked = true;
      for (let i = 0; i < count; i++) {
        if ((await reqBtns.nth(i).getAttribute("aria-checked").catch(() => null)) !== "true") {
          allChecked = false;
          break;
        }
      }
      if (allChecked) {
        logger.debug({ count, clickedCount }, "Checked individual (필수) agreement buttons");
        return;
      }
      logger.warn({ count, clickedCount }, "Some (필수) buttons still unchecked — continuing to legacy fallback");
    }
  } catch {
    // fall through to legacy fallbacks
  }

  // Fallback 2 (legacy DOM variants): text-match click via evaluate
  const clicked = await clickByText(page, ["모두 동의하기", "전체 동의하기", "모두동의", "전체동의"]);
  if (clicked) {
    logger.debug("Clicked 모두 동의하기 via evaluate (legacy fallback)");
    return;
  }

  // Fallback 3 (legacy): hidden native checkbox via input selectors
  const checkboxSelectors = [
    "input[id*='allAgree']",
    "input[id*='all_agree']",
    "input[id*='allCheck']",
    "input[type='checkbox'][id*='all']",
  ];
  for (const sel of checkboxSelectors) {
    try {
      const el = page.locator(sel).first();
      await el.waitFor({ state: "attached", timeout: 1_500 });
      const isChecked = await el.isChecked();
      if (!isChecked) await el.click({ force: true });
      logger.debug({ sel }, "Checked all-agree checkbox (legacy fallback)");
      return;
    } catch { /* try next */ }
  }

  logger.warn("Could not check agreements — submit button may remain disabled");
}

export const ktAccountsAutomation: CarrierAutomation = {
  carrier: "kt" as CarrierCode,
  portalId: "kt_accounts",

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

      // Wait for the page to render (React hydration)
      await page.waitForTimeout(2_000);

      // CAPTCHA guard — visible iframe/widget only (invisible reCAPTCHA textarea is normal)
      const hasCaptcha =
        (await page.$("iframe[src*='captcha'][style*='display: block']")) ||
        (await page.$(".g-recaptcha[style*='display: block']")) ||
        (await page.$("iframe[src*='recaptcha'][style*='display: block']"));
      if (hasCaptcha) {
        throw new KtAccountsError("CAPTCHA detected on KT accounts page", "CAPTCHA");
      }

      // ------------------------------------------------------------------
      // 1. 이름 입력  (name / userName / 이름 placeholder)
      // ------------------------------------------------------------------
      hooks?.setStep?.("이름 확인중");
      await fillField(page, [
        "input[name='name']",
        "input[id='name']",
        "input[name='userName']",
        "input[id='userName']",
        "input[placeholder*='이름']",
        "input[placeholder*='성명']",
        ".inp-name input",
        "[class*='name'] input",
      ], params.name, FILL_TIMEOUT);

      // ------------------------------------------------------------------
      // 2. 주민등록번호 — 단일 통합 필드 "YYMMDD-G"
      //    실제 DOM: input[name='rrn'], maxlength=10, type=text, text-transparent
      // ------------------------------------------------------------------
      hooks?.setStep?.("주민등록번호 확인중");
      const rrnValue = `${params.birthdate}-${genderDigit}`;
      await fillField(page, [
        "input[name='rrn']",
        "input[id='rrn']",
        "input[placeholder*='생년월일']",
        "input[name='jumin']",
        "input[id='jumin']",
        "input[name='ssn']",
        "input[id='ssn']",
      ], rrnValue, FILL_TIMEOUT);

      // ------------------------------------------------------------------
      // 3. 통신사 드롭다운 선택
      // ------------------------------------------------------------------
      hooks?.setStep?.("통신사 확인중");
      await selectCarrier(page, params.carrier);
      logger.debug(
        { carrier: params.carrier, pageUrl: page.url() },
        "Carrier selected — waiting for React re-render",
      );

      // Wait for React to re-render after carrier selection.
      // Selecting a carrier (especially MVNO variants) triggers a state update
      // that can briefly unmount/remount form fields. networkidle catches any
      // async validation fetch; the explicit timeout covers pure re-renders.
      await page.waitForLoadState("networkidle", { timeout: 5_000 }).catch(() => {});
      await page.waitForTimeout(800);
      logger.debug({ carrier: params.carrier, pageUrl: page.url() }, "Post-carrier wait done");

      // ------------------------------------------------------------------
      // 4. 휴대폰 번호 입력  (실제 DOM: input[name='phoneNumber'])
      // ------------------------------------------------------------------
      hooks?.setStep?.("휴대폰 번호 입력 중");
      await fillField(page, [
        "input[name='phoneNumber']",
        "input[id='phoneNumber']",
        "input[placeholder*='숫자만 입력']",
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
      ], params.phone, FILL_TIMEOUT);

      // ------------------------------------------------------------------
      // 5. 모두 동의하기 체크
      // ------------------------------------------------------------------
      hooks?.setStep?.("본인 확인 진행중");
      await checkAllAgreements(page);
      // Brief pause for React re-render after agreement toggle
      await page.waitForTimeout(300);

      // ------------------------------------------------------------------
      // 6. 인증번호 받기 클릭
      // ------------------------------------------------------------------
      hooks?.setStep?.("인증번호 요청 중");

      // Fast path: text-match via evaluate (no per-selector timeout)
      const otpBtnClicked = await clickByText(
        page,
        ["인증번호 받기", "인증번호 발송", "인증번호 전송", "인증번호요청", "인증번호받기"],
        "button,a,input[type='submit'],input[type='button']",
      );

      if (!otpBtnClicked) {
        // Fallback: selector-based (short per-selector timeout)
        await clickButton(page, [
          "button:has-text('인증번호 받기')",
          "button:has-text('인증번호 발송')",
          "button[id*='send']",
          "#sendBtn",
          ".btn-send",
        ]);
      }

      // ------------------------------------------------------------------
      // 7. OTP 입력란 대기
      // ------------------------------------------------------------------
      // Race the OTP field appearing against a KT error modal. The real OTP
      // field placeholder is "6자리 숫자를 입력해주세요"; KT also surfaces
      // errors in a modal (e.g. "인증번호 요청 중 오류가 발생했습니다",
      // "한국모바일인증 본인인증이 차단된 상태입니다"). Detecting the modal
      // lets us throw the actual Korean message instead of a generic timeout.
      const otpSelectors = [
        "input[name='authNum']",
        "input[name='certNum']",
        "input[name='otp']",
        "input[name='verifyNum']",
        "input[id='authNum']",
        "input[id='certNum']",
        "input[placeholder*='인증번호']",
        "input[placeholder*='인증 번호']",
        "input[placeholder*='6자리']",
        "[class*='otp'] input",
        "[class*='auth'] input[type='number']",
        "[class*='cert'] input",
      ];

      const otpOutcome = await waitForOtpOrError(page, otpSelectors, 20_000);
      if (otpOutcome.kind === "error") {
        throw new KtAccountsError(otpOutcome.message, "PORTAL_ERROR");
      }
      if (otpOutcome.kind === "timeout") {
        throw new KtAccountsError(
          "OTP 입력란이 나타나지 않았습니다 — 인증번호 발송에 실패했을 수 있습니다",
          "TIMEOUT",
        );
      }

      logger.info(
        { carrier: params.carrier, otpSelector: otpOutcome.selector },
        "OTP dispatched — awaiting user input",
      );
      hooks?.setStep?.("인증번호 발송 완료 — OTP 입력 대기");
      return { page, context };
    } catch (err) {
      await context.close().catch(() => {});
      throw err;
    }
  },

  async confirmOtp(page: Page, code: string): Promise<boolean> {
    // Snapshot URL before OTP entry — used to detect navigation success.
    const urlBefore = page.url();

    // Fill OTP field
    // Playwright 레코딩 기준: getByRole('textbox', { name: '인증번호' })
    // accounts.kt.com 실제 placeholder: "6자리 숫자를 입력해주세요"
    await fillField(page, [
      "input[name='authNum']",
      "input[name='certNum']",
      "input[name='otp']",
      "input[name='verifyNum']",
      "input[id='authNum']",
      "input[id='certNum']",
      "input[aria-label*='인증번호']",
      "input[placeholder*='인증번호']",
      "input[placeholder*='인증 번호']",
      "input[placeholder*='6자리']",
      "[class*='otp'] input",
      "[class*='auth'] input[type='number']",
      "[class*='cert'] input",
    ], code);

    // Short pause — KT /identify/auth auto-confirms as soon as 6 digits are
    // typed; other variants need a button click. 400 ms is enough for the
    // auto-confirm path to fire before we try the button.
    await page.waitForTimeout(400);

    // Attempt confirm button — NON-FATAL.
    try {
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
    } catch {
      logger.debug({ url: page.url() }, "confirmOtp: no confirm button (auto-submit portal)");
    }

    // ── 결과 감지: 고정 대기 없이 이벤트 주도 ──────────────────────────────
    // waitForFunction 이 ~100 ms 간격으로 DOM을 폴링하여 성공/실패 텍스트가
    // 나타나는 즉시 반환한다. waitForURL 은 내비게이션 발생 시 즉시 반환한다.
    // 둘 다 10 초 타임아웃을 가지며, Promise.race 로 먼저 오는 신호를 사용한다.

    type Signal = "success" | "failure" | "nav" | "timeout";

    const textSignal = page
      .waitForFunction(
        () => {
          const b = document.body ? document.body.innerText : "";
          if (
            b.includes("인증되었습니다") ||       // KT 성공 메시지 (Playwright 레코딩 확인)
            b.includes("본인인증이 완료") ||
            b.includes("인증이 완료") ||
            b.includes("완료되었습니다") ||
            b.includes("인증 성공") ||
            b.includes("성공적으로 인증")
          )
            return "success";
          if (
            b.includes("잘못된 인증번호입니다") ||  // KT 실패 메시지 (Playwright 레코딩 확인)
            b.includes("확인 후 다시 입력해주세요") || // KT 실패 서브메시지
            b.includes("잘못된 인증번호") ||
            b.includes("인증번호가 올바르지") ||
            b.includes("인증번호를 확인") ||
            b.includes("일치하지 않") ||
            b.includes("유효하지 않") ||
            b.includes("오류가 발생")
          )
            return "failure";
          return false; // keep polling
        },
        undefined,
        { timeout: 10_000 },
      )
      .then((h) => h.jsonValue() as Promise<Signal>)
      .catch(() => null);

    const navSignal = page
      .waitForURL((url) => url.href !== urlBefore, { timeout: 10_000 })
      .then((): Signal => "nav")
      .catch(() => null);

    const timeoutSignal = new Promise<Signal>((resolve) =>
      setTimeout(() => resolve("timeout"), 10_000),
    );

    const signal = await Promise.race([textSignal, navSignal, timeoutSignal]);

    logger.info({ signal, url: page.url() }, "KT accounts: confirmOtp signal");

    if (signal === "success") return true;
    if (signal === "failure") return false;

    if (signal === "nav") {
      const finalUrl = page.url();
      const isKnownEntryPage =
        finalUrl.includes("/identify/personal") || finalUrl.includes("/identify/auth");
      if (!isKnownEntryPage) {
        logger.info({ finalUrl }, "KT accounts: navigated away — success");
        return true;
      }
      // 다시 입력 페이지로 돌아온 경우 → 실패
      logger.warn({ finalUrl }, "KT accounts: navigated back to entry — failure");
      return false;
    }

    // timeout — 마지막 수단: body 텍스트 스냅샷 확인
    const bodyText = await page.locator("body").innerText().catch(() => "");
    if (
      bodyText.includes("인증되었습니다") ||
      bodyText.includes("본인인증이 완료") ||
      bodyText.includes("인증이 완료") ||
      bodyText.includes("완료되었습니다") ||
      bodyText.includes("인증 성공")
    ) {
      logger.info("KT accounts: success text found after timeout");
      return true;
    }
    if (
      bodyText.includes("잘못된 인증번호입니다") ||
      bodyText.includes("확인 후 다시 입력해주세요") ||
      bodyText.includes("잘못된 인증번호") ||
      bodyText.includes("인증번호가 올바르지") ||
      bodyText.includes("인증번호를 확인") ||
      bodyText.includes("일치하지 않") ||
      bodyText.includes("유효하지 않")
    ) {
      logger.warn("KT accounts: failure text found after timeout");
      return false;
    }

    const errorCount = await page
      .locator(".error-msg, .err-msg, [class*='error']:visible, [class*='invalid']:visible")
      .count();
    if (errorCount > 0) return false;

    logger.warn({ url: page.url() }, "KT accounts: confirmOtp — no signal, assuming success");
    return true;
  },
};
