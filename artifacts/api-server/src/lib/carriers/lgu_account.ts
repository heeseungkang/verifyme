/**
 * LG U+ 계정 포털 본인인증 자동화
 *
 * 대상: https://account.lguplus.com/signup/type (회원가입 본인확인 플로우)
 *
 * 흐름:
 *   0. /signup/type 접속
 *   1. 하단 확인 버튼 클릭
 *   2. 이름 / 성별(남성|여성) / 내국인 / 생년월일(YYYYMMDD) / 통신사 / 휴대폰 번호 입력
 *   3. 전체동의 체크
 *   4. SMS 인증하기 클릭
 *   5. 다음 페이지로 redirect → OTP 발송 완료
 *   6. confirmOtp: OTP 입력 → 확인 → redirect or 성공 텍스트 확인
 *
 * 지원 통신사 코드: lgu, lgu_mvno
 *
 * params.birthdate : YYMMDD (6자리) — 내부적으로 YYYYMMDD 8자리로 변환
 * params.genderDigit: "1"|"3" → 남성, "2"|"4" → 여성  (기본값 "1")
 *
 * NOTE: 모바일 viewport (390×844, Galaxy S20 UA) 사용.
 *       LGU+ 계정 포털은 모바일 레이아웃에서 폼 구조가 더 단순합니다.
 */

import type { Page, BrowserContext } from "playwright";
import type { CarrierAutomation, CarrierRequestParams, CarrierCode, RequestOtpHooks } from "./types";
import { browserPool } from "../browser-pool";
import { logger } from "../logger";

const LGU_SIGNUP_URL = "https://account.lguplus.com/signup/type";
const NAV_TIMEOUT  = 45_000;
const ACT_TIMEOUT  = 8_000;
const FILL_TIMEOUT = 10_000;

/** Mobile context options — Galaxy S21 UA, 390×844 viewport */
const MOBILE_CONTEXT_OPTIONS = {
  userAgent:
    "Mozilla/5.0 (Linux; Android 12; SM-G991B) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/138.0.0.0 Mobile Safari/537.36",
  viewport: { width: 390, height: 844 },
  isMobile: true,
  hasTouch: true,
};

export class LguAccountError extends Error {
  constructor(
    message: string,
    public readonly code:
      | "CAPTCHA"
      | "TIMEOUT"
      | "PAGE_CHANGED"
      | "FAILED"
      | "CARRIER_NOT_FOUND"
      | "PORTAL_ERROR",
  ) {
    super(message);
    this.name = "LguAccountError";
  }
}

/** YYMMDD → YYYYMMDD (8자리). YY<30 → 20YY, else → 19YY */
function expandBirthdate(yymmdd: string): string {
  if (yymmdd.length === 8) return yymmdd;
  const yy = parseInt(yymmdd.slice(0, 2), 10);
  const prefix = yy < 30 ? "20" : "19";
  return prefix + yymmdd;
}

/** genderDigit "1"|"3" → "남성", "2"|"4" → "여성" */
function resolveGender(digit: string | undefined): "남성" | "여성" {
  if (digit === "2" || digit === "4") return "여성";
  return "남성";
}

/** LG U+ 통신사 코드 → 포털 드롭다운 표시 텍스트 후보 */
const CARRIER_TEXTS: Record<string, string[]> = {
  lgu:      ["LG U+", "LGU+", "LG유플러스"],
  lgu_mvno: ["LG U+ 알뜰폰", "LGU+ 알뜰폰", "LG U+알뜰폰", "LG 알뜰폰", "알뜰폰(LGU+)"],
};

/** Fill a field by trying each selector in order. */
async function fillField(
  page: Page,
  selectors: string[],
  value: string,
  timeout = FILL_TIMEOUT,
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
  throw new LguAccountError(
    `fillField: no matching input for selectors: ${selectors.join(", ")}`,
    "PAGE_CHANGED",
  );
}

/** Click the first matching element from the selector list. */
async function clickButton(page: Page, selectors: string[], timeout = ACT_TIMEOUT): Promise<void> {
  for (const sel of selectors) {
    try {
      const el = page.locator(sel).first();
      await el.waitFor({ state: "visible", timeout });
      await el.click();
      return;
    } catch {
      // try next
    }
  }
  throw new LguAccountError(
    `clickButton: no matching element for selectors: ${selectors.join(", ")}`,
    "PAGE_CHANGED",
  );
}

/** Dump all visible inputs/buttons/selects to logger for debugging page structure. */
async function dumpDom(page: Page, label: string): Promise<void> {
  try {
    const info = await page.evaluate(() => {
      const toInfo = (el: Element) => ({
        tag: el.tagName.toLowerCase(),
        type: (el as HTMLInputElement).type ?? null,
        name: el.getAttribute("name"),
        id: el.getAttribute("id"),
        placeholder: el.getAttribute("placeholder"),
        class: el.className?.toString().slice(0, 80),
        value: (el as HTMLInputElement).value?.slice(0, 30),
        text: ((el as HTMLElement).innerText ?? "").trim().slice(0, 40),
        disabled: (el as HTMLInputElement).disabled,
        visible: (el as HTMLElement).offsetParent !== null,
      });
      return {
        inputs: Array.from(document.querySelectorAll("input")).map(toInfo),
        selects: Array.from(document.querySelectorAll("select")).map(toInfo),
        buttons: Array.from(document.querySelectorAll("button,input[type='submit']"))
          .filter((el) => (el as HTMLElement).offsetParent !== null)
          .map(toInfo),
        url: window.location.href,
        title: document.title,
      };
    });
    logger.debug({ label, ...info }, "LGU+ DOM dump");
  } catch (e) {
    logger.debug({ label, err: String(e) }, "LGU+ DOM dump failed");
  }
}

/** Click a radio/button by visible text via evaluate(). Returns true if clicked. */
async function clickByText(
  page: Page,
  texts: string[],
  tags = "button,label,div,span,a,li,input",
): Promise<boolean> {
  return page.evaluate(
    ({ texts, tags }) => {
      const candidates = Array.from(document.querySelectorAll<HTMLElement>(tags));
      for (const el of candidates) {
        const t = (el.innerText ?? el.getAttribute("value") ?? "").trim();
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
 * Select gender radio button (남성 / 여성).
 * LGU+ identification page uses id="MALE" / id="FEMALE" radio inputs.
 */
async function selectGender(page: Page, gender: "남성" | "여성"): Promise<void> {
  const radioId = gender === "남성" ? "MALE" : "FEMALE";
  const radioValue = gender === "남성" ? "MALE" : "FEMALE";

  // Method 1: direct radio click by id (confirmed from DOM analysis)
  const idClicked = await page.evaluate((id) => {
    const el = document.querySelector<HTMLInputElement>(`input[id='${id}']`) ||
               document.querySelector<HTMLInputElement>(`input[value='${id}']`);
    if (el) { el.click(); el.dispatchEvent(new Event("change", { bubbles: true })); return true; }
    return false;
  }, radioId);
  if (idClicked) { logger.debug({ gender, radioId }, "LGU+ gender selected via id radio"); return; }

  // Method 2: find radio by value
  const valueClicked = await page.evaluate((val) => {
    const radios = Array.from(document.querySelectorAll<HTMLInputElement>("input[type='radio']"));
    const target = radios.find((r) => r.value === val || r.value === val.slice(0, 1) || r.value.toUpperCase() === val);
    if (target) { target.click(); target.dispatchEvent(new Event("change", { bubbles: true })); return true; }
    return false;
  }, radioValue);
  if (valueClicked) { logger.debug({ gender }, "LGU+ gender selected via radio value"); return; }

  // Method 3: text click fallback
  const clicked = await clickByText(page, [gender], "label,button,span,div,li");
  if (clicked) { logger.debug({ gender }, "LGU+ gender selected via text click"); return; }

  logger.warn({ gender }, "LGU+ gender radio not found — continuing");
}

/**
 * Select 내국인 (Korean national) vs 외국인 — always pick 내국인.
 * LGU+ identification page uses id="DOMESTIC" / id="FOREIGNER" radio inputs.
 */
async function selectNational(page: Page): Promise<void> {
  // Method 1: direct radio click by id (confirmed from DOM analysis)
  const idClicked = await page.evaluate(() => {
    const el = document.querySelector<HTMLInputElement>("input[id='DOMESTIC']") ||
               document.querySelector<HTMLInputElement>("input[value='DOMESTIC']");
    if (el) { el.click(); el.dispatchEvent(new Event("change", { bubbles: true })); return true; }
    return false;
  });
  if (idClicked) { logger.debug("LGU+ 내국인 selected via id=DOMESTIC radio"); return; }

  // Method 2: text click fallback
  const clicked = await clickByText(page, ["내국인", "내국인(한국인)", "국내"], "label,button,span,div,li");
  if (clicked) { logger.debug("LGU+ 내국인 selected via text click"); return; }

  // Method 3: radio value fallback
  await page.evaluate(() => {
    const radios = Array.from(document.querySelectorAll<HTMLInputElement>("input[type='radio']"));
    const target = radios.find(
      (r) => r.value === "KR" || r.value === "domestic" || r.value === "Korean" ||
             r.parentElement?.textContent?.includes("내국인"),
    );
    if (target) { target.click(); target.dispatchEvent(new Event("change", { bubbles: true })); }
  });
  logger.debug("LGU+ 내국인 selected");
}

/**
 * Select the carrier from the dropdown on the LGU+ signup form.
 * Tries native <select> first, then visible custom dropdown.
 */
async function selectCarrier(page: Page, carrier: CarrierCode): Promise<void> {
  const targetTexts = CARRIER_TEXTS[carrier] ?? CARRIER_TEXTS["lgu"];

  // Method 1: native <select> set-by-text
  const ok = await page.evaluate((texts) => {
    const selects = Array.from(document.querySelectorAll<HTMLSelectElement>("select"));
    for (const sel of selects) {
      for (const opt of Array.from(sel.options)) {
        if (texts.some((t: string) => opt.text.includes(t) || t.includes(opt.text.trim()))) {
          sel.value = opt.value;
          sel.dispatchEvent(new Event("change", { bubbles: true }));
          sel.dispatchEvent(new Event("input", { bubbles: true }));
          return true;
        }
      }
    }
    return false;
  }, targetTexts);

  if (ok) {
    logger.debug({ carrier, targetTexts }, "LGU+ carrier selected via native <select>");
    await page.waitForTimeout(400);
    return;
  }

  // Method 2: click visible custom dropdown then option
  const triggerSels = [
    "[role='combobox']",
    "[aria-haspopup='listbox']",
    "[aria-haspopup='true']",
    "button[class*='select']",
    "[class*='carrier'] button",
    "[class*='telecom'] button",
    "button:has-text('통신사')",
    "button:has-text('선택')",
    "select + button",
  ];

  for (const triggerSel of triggerSels) {
    try {
      await page.locator(triggerSel).first().click({ timeout: 2_000 });
      await page.waitForTimeout(400);
      for (const text of targetTexts) {
        try {
          const item = page
            .locator(`li:has-text("${text}"), [role='option']:has-text("${text}"), a:has-text("${text}")`)
            .first();
          await item.waitFor({ state: "visible", timeout: 2_000 });
          await item.click();
          logger.debug({ carrier, text }, "LGU+ carrier selected via custom dropdown");
          return;
        } catch { /* try next text */ }
      }
    } catch { /* try next trigger */ }
  }

  // Method 3: plain text click
  const clicked = await clickByText(page, targetTexts, "li,option,[role='option'],button,label");
  if (clicked) {
    logger.debug({ carrier, targetTexts }, "LGU+ carrier selected via text click");
    return;
  }

  logger.warn({ carrier }, "LGU+ carrier dropdown not found — continuing");
}

/**
 * Check 전체동의 on LGU+ identification form.
 *
 * DOM analysis confirmed: the page has 4 individual agreement buttons
 * (class contains "e1r0tkjj4", aria-checked="false") — one per required term.
 * There is NO single "전체동의" button; clicking each of the 4 buttons checks
 * the corresponding agreement. After all 4 are checked the SMS button becomes enabled.
 */
async function checkAllAgreements(page: Page): Promise<void> {
  // Method 1: click all 4 individual agreement toggle buttons (confirmed from DOM analysis)
  // These are the aria-checked="false" buttons with class *e1r0tkjj4
  const clickedCount = await page.evaluate(() => {
    const btns = Array.from(document.querySelectorAll<HTMLButtonElement>("button"))
      .filter((el) => {
        if (!el.offsetParent) return false;
        const cls = (el.className || "").toString();
        return cls.includes("e1r0tkjj4");
      });
    btns.forEach((b) => b.click());
    return btns.length;
  });

  if (clickedCount > 0) {
    logger.debug({ clickedCount }, "LGU+ agreements checked via e1r0tkjj4 buttons");
    await page.waitForTimeout(400);
    return;
  }

  // Method 2: aria-checked="false" buttons (generic fallback for layout changes)
  const ariaClicked = await page.evaluate(() => {
    const btns = Array.from(document.querySelectorAll<HTMLButtonElement>("button[aria-checked='false']"))
      .filter((el) => el.offsetParent !== null);
    btns.forEach((b) => b.click());
    return btns.length;
  });
  if (ariaClicked > 0) {
    logger.debug({ ariaClicked }, "LGU+ agreements checked via aria-checked=false buttons");
    await page.waitForTimeout(400);
    return;
  }

  // Method 3: "전체동의" text button
  const textClicked = await clickByText(page, ["전체동의", "모두동의", "전체 동의", "모두 동의"], "button,label,span,div");
  if (textClicked) { logger.debug("LGU+ 전체동의 clicked via text"); return; }

  // Method 4: native checkboxes
  await page.evaluate(() => {
    const checkboxes = Array.from(document.querySelectorAll<HTMLInputElement>("input[type='checkbox']"));
    checkboxes.forEach((cb) => { if (!cb.checked) cb.click(); });
  });
  logger.debug("LGU+ agreements: fallback — clicked all native checkboxes");
}

/** Known LGU+ error patterns */
const LGU_ERROR_PATTERNS = [
  "오류가 발생",
  "이미 가입",
  "가입할 수 없",
  "차단",
  "일치하지 않",
  "올바르지 않",
  "초과",
  "인증에 실패",
  "존재하지 않",
  "유효하지 않",
];

/**
 * Poll for OTP input OR a LGU+ error. Returns kind "otp", "redirect", "error", or "timeout".
 */
async function waitForOtpOrRedirect(
  page: Page,
  startUrl: string,
  timeout: number,
): Promise<{ kind: "otp" | "redirect" | "error" | "timeout"; message?: string }> {
  const deadline = Date.now() + timeout;
  const otpSelStr = [
    "input[name='authNum']",
    "input[name='certNum']",
    "input[name='otp']",
    "input[name='smsCode']",
    "input[name='verifyCode']",
    "input[placeholder*='인증번호']",
    "input[placeholder*='인증 번호']",
    "input[placeholder*='6자리']",
    "input[placeholder*='번호를 입력']",
    "[class*='otp'] input",
    "[class*='auth'] input",
    "[class*='cert'] input",
  ].join(",");

  while (Date.now() < deadline) {
    const result = await page.evaluate(
      ({ otpSel, patterns, startUrl }) => {
        // Redirect?
        if (window.location.href !== startUrl) {
          return { kind: "redirect" as const };
        }
        // OTP input present?
        const otp = Array.from(document.querySelectorAll<HTMLElement>(otpSel)).find(
          (el) => el.offsetParent !== null || el.getClientRects().length > 0,
        );
        if (otp) return { kind: "otp" as const };
        // Error text?
        const text = (document.body?.innerText || "").replace(/\s+/g, " ");
        const hit = patterns.find((p: string) => text.includes(p));
        if (hit) {
          const idx = text.indexOf(hit);
          const snippet = text.slice(Math.max(0, idx - 40), idx + 80).trim();
          return { kind: "error" as const, message: snippet };
        }
        return { kind: "none" as const };
      },
      { otpSel: otpSelStr, patterns: LGU_ERROR_PATTERNS, startUrl },
    ).catch(() => ({ kind: "none" as const }));

    if (result.kind === "redirect" || result.kind === "otp" || result.kind === "error") {
      return result as { kind: "otp" | "redirect" | "error" | "timeout"; message?: string };
    }

    // Also check via Playwright URL (handles cross-origin redirects evaluate can't see)
    const currentUrl = page.url();
    if (currentUrl !== startUrl) {
      return { kind: "redirect" };
    }

    await page.waitForTimeout(500);
  }
  return { kind: "timeout" };
}

export const lguAccountAutomation: CarrierAutomation = {
  carrier: "lgu" as CarrierCode,

  async requestOtp(
    params: CarrierRequestParams,
    hooks?: RequestOtpHooks,
  ): Promise<{ page: Page; context: BrowserContext }> {
    const { page, context } = await browserPool.newPage(
      undefined,
      undefined,
      MOBILE_CONTEXT_OPTIONS,
    );
    hooks?.onPage?.(page);

    const gender   = resolveGender(params.genderDigit);
    const birthdate8 = expandBirthdate(params.birthdate);

    try {
      logger.info(
        { carrier: params.carrier, phone: `****${params.phone.slice(-4)}` },
        "LGU+ account portal: navigating to signup/type",
      );

      hooks?.setStep?.("LGU+ 인증 페이지 접속 중");
      await page.goto(LGU_SIGNUP_URL, {
        timeout: NAV_TIMEOUT,
        waitUntil: "domcontentloaded",
      });

      await page.waitForTimeout(2_000);

      // ------------------------------------------------------------------
      // 1. /signup/type 확인 버튼 클릭
      //    페이지에는 약관 동의 유형 선택 + 하단 확인 버튼이 있음
      // ------------------------------------------------------------------
      hooks?.setStep?.("본인인증 방식 선택 중");

      // 먼저 "휴대폰 본인확인" 또는 "SMS" 옵션이 있으면 선택
      await clickByText(
        page,
        ["휴대폰 본인확인", "휴대폰", "SMS 인증", "본인확인"],
        "button,label,a,div,li,span",
      ).catch(() => {});
      await page.waitForTimeout(500);

      // 하단 확인 버튼
      await clickButton(page, [
        "button:has-text('확인')",
        "button[type='submit']:has-text('확인')",
        "a:has-text('확인')",
        "button:has-text('다음')",
        "button:has-text('시작')",
        "[class*='confirm'] button",
        "[class*='next'] button",
        ".btn-confirm",
        ".btn-next",
        ".btn-primary",
      ]);

      await page.waitForTimeout(1_500);
      logger.debug({ url: page.url() }, "LGU+ signup/type: 확인 clicked");

      // ------------------------------------------------------------------
      // 2. 이름 입력
      // ------------------------------------------------------------------
      hooks?.setStep?.("이름 입력 중");
      await fillField(page, [
        "input[name='name']",
        "input[name='custNm']",
        "input[name='userName']",
        "input[id='name']",
        "input[id='custNm']",
        "input[placeholder*='이름']",
        "input[placeholder*='성명']",
        "[class*='name'] input",
      ], params.name, FILL_TIMEOUT);

      // ------------------------------------------------------------------
      // 3. 성별 선택
      // ------------------------------------------------------------------
      hooks?.setStep?.("성별 선택 중");
      await selectGender(page, gender);
      await page.waitForTimeout(300);

      // ------------------------------------------------------------------
      // 4. 내국인 선택
      // ------------------------------------------------------------------
      await selectNational(page);
      await page.waitForTimeout(300);

      // ------------------------------------------------------------------
      // 5. 생년월일 입력 (YYYYMMDD 8자리)
      //    단일 필드이거나 년/월/일 분리 필드일 수 있음
      // ------------------------------------------------------------------
      hooks?.setStep?.("생년월일 입력 중");

      // 단일 통합 필드 시도
      const singleFilled = await fillField(page, [
        "input[name='birthDt']",
        "input[name='birthDate']",
        "input[name='birthday']",
        "input[name='birth']",
        "input[id='birthDt']",
        "input[placeholder*='생년월일']",
        "input[placeholder*='19']",
        "input[placeholder*='YYYYMMDD']",
        "input[maxlength='8']",
      ], birthdate8, FILL_TIMEOUT).then(() => true).catch(() => false);

      if (!singleFilled) {
        // 분리 필드 (년 4자리 / 월 2자리 / 일 2자리)
        const yyyy = birthdate8.slice(0, 4);
        const mm   = birthdate8.slice(4, 6);
        const dd   = birthdate8.slice(6, 8);
        await fillField(page, [
          "input[name='birthYear']",
          "input[name='byear']",
          "input[placeholder*='년']",
          "input[placeholder='YYYY']",
        ], yyyy, FILL_TIMEOUT).catch(() => {});
        await fillField(page, [
          "input[name='birthMonth']",
          "input[name='bmonth']",
          "input[placeholder*='월']",
          "input[placeholder='MM']",
        ], mm, FILL_TIMEOUT).catch(() => {});
        await fillField(page, [
          "input[name='birthDay']",
          "input[name='bday']",
          "input[placeholder*='일']",
          "input[placeholder='DD']",
        ], dd, FILL_TIMEOUT).catch(() => {});
      }

      // ------------------------------------------------------------------
      // 6. 통신사 선택
      // ------------------------------------------------------------------
      hooks?.setStep?.("통신사 선택 중");
      await selectCarrier(page, params.carrier);
      await page.waitForTimeout(800);

      // ------------------------------------------------------------------
      // 6-B. 통신사 선택 후 "다음" 버튼이 있으면 클릭 (multi-step 폼 대응)
      //      통신사 선택 → 다음 페이지로 이동하는 경우
      // ------------------------------------------------------------------
      hooks?.setStep?.("다음 단계 이동 중");
      const urlAfterCarrier = page.url();

      // 다음/계속 버튼 시도 (실패해도 계속)
      await clickButton(page, [
        "button:has-text('다음')",
        "button:has-text('계속')",
        "button:has-text('Next')",
        "button[class*='next']",
        "[class*='btn-next']",
        ".btn-next",
      ]).catch(() => {});

      await page.waitForTimeout(1_000);

      // URL이 바뀌었으면 새 페이지, 아니면 same-page
      const urlAfterNext = page.url();
      logger.debug({ urlAfterCarrier, urlAfterNext }, "LGU+ carrier→next transition");

      // 페이지 스크롤 다운 (아래에 더 있을 수 있음)
      await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight / 2));
      await page.waitForTimeout(500);

      // 현재 페이지 DOM 구조 덤프 (디버깅용)
      await dumpDom(page, "after-carrier-selection");

      // ------------------------------------------------------------------
      // 7. 휴대폰 번호 입력
      //    DOM analysis confirmed: input[name='phoneNumber'], type=tel, maxLen=13
      //    Placeholder: "010-0000-0000" (dash format, 13 chars)
      //    React native setter: fill with raw 11 digits → auto-formats to 010-XXXX-XXXX
      // ------------------------------------------------------------------
      hooks?.setStep?.("휴대폰 번호 입력 중");

      // React native input value setter — required for React-controlled inputs
      const reactFill = async (selector: string, value: string): Promise<boolean> => {
        return page.evaluate(({ sel, val }) => {
          const el = document.querySelector<HTMLInputElement>(sel);
          if (!el) return false;
          el.focus();
          const nativeSet = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value")?.set;
          if (nativeSet) nativeSet.call(el, val);
          el.dispatchEvent(new Event("input", { bubbles: true }));
          el.dispatchEvent(new Event("change", { bubbles: true }));
          return true;
        }, { sel: selector, val: value });
      };

      // Method 1: confirmed selector from DOM analysis — input[name='phoneNumber']
      const phonePrimaryFilled = await reactFill("input[name='phoneNumber']", params.phone);
      if (phonePrimaryFilled) {
        logger.debug("LGU+ phone filled via input[name='phoneNumber'] (React native setter)");
      }

      // Method 2 (fallback): try other common single-field selectors
      const phoneSingleFilled = phonePrimaryFilled || await (async () => {
        const singleSelectors = [
          "input[name='mblNum']",
          "input[name='phoneNum']",
          "input[name='mobileNo']",
          "input[name='mobile']",
          "input[name='phone']",
          "input[name='tel']",
          "input[name='telNo']",
          "input[name='hpNo']",
          "input[id='mblNum']",
          "input[id='phoneNum']",
          "input[id='hpNo']",
          "input[placeholder*='010-0000-0000']",
          "input[placeholder*='휴대폰 번호']",
          "input[placeholder*='전화번호']",
          "input[placeholder*='숫자만']",
          "input[placeholder*='번호를 입력']",
          "input[placeholder*='휴대폰번호']",
          "input[placeholder*='- 없이']",
          "input[type='tel']",
          "[class*='phone'] input",
          "[class*='mobile'] input",
        ];
        for (const sel of singleSelectors) {
          try {
            const el = page.locator(sel).first();
            await el.waitFor({ state: "visible", timeout: 1_500 });
            await el.click();
            await el.fill("");
            await el.type(params.phone, { delay: 50 });
            logger.debug({ sel }, "LGU+ phone filled (single fallback)");
            return true;
          } catch { /* try next */ }
        }
        return false;
      })();

      if (!phoneSingleFilled) {
        // 3-분리 필드 시도 (010 | 4430 | 9113)
        const p1 = params.phone.slice(0, 3);   // 010
        const p2 = params.phone.slice(3, 7);   // 4430
        const p3 = params.phone.slice(7);      // 9113

        const splitFilled = await page.evaluate(({ p1, p2, p3 }) => {
          const inputs = Array.from(document.querySelectorAll<HTMLInputElement>("input[type='tel'], input[type='number'], input[type='text']"))
            .filter((el) => el.offsetParent !== null);
          // Look for 3 consecutive phone-like inputs
          const phoneInputs = inputs.filter((el) =>
            (el.maxLength <= 4 || el.maxLength === -1) &&
            (el.placeholder?.includes("010") || el.placeholder?.includes("xxxx") ||
             el.placeholder === "" || el.placeholder?.match(/^0+$/))
          );
          if (phoneInputs.length >= 3) {
            const setVal = (el: HTMLInputElement, v: string) => {
              el.focus();
              Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value")
                ?.set?.call(el, v);
              el.dispatchEvent(new Event("input", { bubbles: true }));
              el.dispatchEvent(new Event("change", { bubbles: true }));
            };
            setVal(phoneInputs[phoneInputs.length - 3], p1);
            setVal(phoneInputs[phoneInputs.length - 2], p2);
            setVal(phoneInputs[phoneInputs.length - 1], p3);
            return true;
          }
          return false;
        }, { p1, p2, p3 });

        if (splitFilled) {
          logger.debug("LGU+ phone filled via split-3 fields");
        } else {
          // 마지막 수단: 보이는 모든 text/tel input 중 비어있는 마지막 것에 입력
          const fallbackFilled = await page.evaluate((phone) => {
            const inputs = Array.from(document.querySelectorAll<HTMLInputElement>(
              "input[type='tel'], input[type='text']"
            )).filter((el) => el.offsetParent !== null && !el.readOnly && !el.disabled && el.value === "");
            if (inputs.length === 0) return false;
            const target = inputs[inputs.length - 1];
            target.focus();
            Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value")
              ?.set?.call(target, phone);
            target.dispatchEvent(new Event("input", { bubbles: true }));
            target.dispatchEvent(new Event("change", { bubbles: true }));
            return true;
          }, params.phone);

          if (!fallbackFilled) {
            logger.warn("LGU+ phone: no suitable input found — continuing anyway");
          } else {
            logger.debug("LGU+ phone filled via empty-input fallback");
          }
        }
      }

      await page.waitForTimeout(600);

      await dumpDom(page, "after-phone-fill");

      // ------------------------------------------------------------------
      // 8. 전체동의 체크
      //    스크롤 후 체크박스 클릭
      // ------------------------------------------------------------------
      hooks?.setStep?.("동의 항목 선택 중");
      // 전체동의가 화면 아래에 있을 수 있으므로 스크롤
      await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
      await page.waitForTimeout(600);
      await checkAllAgreements(page);
      await page.waitForTimeout(600);

      // ------------------------------------------------------------------
      // 9. SMS 인증하기 클릭
      //    버튼이 disabled → enabled 될 때까지 최대 3초 대기
      // ------------------------------------------------------------------
      hooks?.setStep?.("SMS 인증 요청 중");
      const urlBefore = page.url();

      // 버튼이 enabled 될 때까지 대기 (전체동의 후 활성화되는 경우)
      for (let i = 0; i < 6; i++) {
        const enabled = await page.evaluate(() => {
          const btns = Array.from(document.querySelectorAll<HTMLButtonElement>(
            "button,input[type='submit'],input[type='button']"
          ));
          return btns.some((b) =>
            (b.textContent?.includes("SMS 인증하기") ||
             b.textContent?.includes("인증번호 발송") ||
             b.textContent?.includes("인증하기") ||
             b.value?.includes("SMS 인증")) &&
            !b.disabled
          );
        });
        if (enabled) break;
        await page.waitForTimeout(500);
      }

      const smsBtnClicked = await clickByText(
        page,
        ["SMS 인증하기", "SMS인증하기", "인증번호 발송", "인증번호 전송", "SMS 인증"],
        "button,a,input[type='submit'],input[type='button']",
      );

      if (!smsBtnClicked) {
        await clickButton(page, [
          "button:has-text('SMS 인증하기')",
          "button:has-text('인증번호 발송')",
          "button:has-text('인증하기')",
          "button:has-text('인증번호 전송')",
          "button[id*='send']",
          "button[id*='sms']",
          ".btn-sms",
          ".btn-send",
          ".btn-auth",
          "button[type='submit']",
        ]);
      }

      logger.info({ url: urlBefore }, "LGU+ SMS 인증하기 clicked — waiting for OTP dispatch");

      // ------------------------------------------------------------------
      // 10. OTP 발송 확인 (redirect 또는 OTP 입력란 출현)
      // ------------------------------------------------------------------
      const outcome = await waitForOtpOrRedirect(page, urlBefore, 25_000);

      if (outcome.kind === "error") {
        throw new LguAccountError(outcome.message ?? "LGU+ 포털 오류", "PORTAL_ERROR");
      }
      if (outcome.kind === "timeout") {
        throw new LguAccountError(
          "SMS 인증 후 응답이 없습니다 — 정보를 확인해주세요",
          "TIMEOUT",
        );
      }

      logger.info(
        { carrier: params.carrier, url: page.url(), kind: outcome.kind },
        "LGU+ OTP dispatched — awaiting user input",
      );
      hooks?.setStep?.("인증번호 발송 완료 — OTP 입력 대기");
      return { page, context };
    } catch (err) {
      await context.close().catch(() => {});
      throw err;
    }
  },

  async confirmOtp(page: Page, code: string): Promise<boolean> {
    const urlBefore = page.url();

    // Fill OTP field
    const filled = await fillField(page, [
      "input[name='authNum']",
      "input[name='certNum']",
      "input[name='otp']",
      "input[name='smsCode']",
      "input[name='verifyCode']",
      "input[name='authCode']",
      "input[placeholder*='인증번호']",
      "input[placeholder*='인증 번호']",
      "input[placeholder*='6자리']",
      "input[placeholder*='번호를 입력']",
      "[class*='otp'] input",
      "[class*='auth'] input",
      "[class*='cert'] input",
    ], code).then(() => true).catch(() => false);

    if (!filled) {
      logger.warn("LGU+ confirmOtp: OTP input not found");
      return false;
    }

    await page.waitForTimeout(800);

    // Confirm button — non-fatal (some portals auto-submit)
    try {
      await clickButton(page, [
        "button:has-text('확인')",
        "button:has-text('인증 확인')",
        "button:has-text('인증확인')",
        "button:has-text('확인하기')",
        "button:has-text('다음')",
        "button[id*='confirm']",
        "button[id*='verify']",
        ".btn-confirm",
        ".btn-verify",
        "button[type='submit']",
      ]);
    } catch {
      logger.debug("LGU+ confirmOtp: no confirm button (auto-submit portal)");
    }

    await page.waitForTimeout(2_000);

    const currentUrl = page.url();

    // 성공: 다른 페이지로 이동했으면 성공
    const navigatedAway =
      currentUrl !== urlBefore &&
      !currentUrl.includes("signup/type") &&
      !currentUrl.includes("signup/auth");

    if (navigatedAway) {
      logger.info({ url: currentUrl }, "LGU+ account: verification redirected — success");
      return true;
    }

    // 성공 텍스트 확인
    const bodyText = await page.locator("body").innerText().catch(() => "");
    if (
      bodyText.includes("인증되었습니다") ||
      bodyText.includes("인증이 완료") ||
      bodyText.includes("본인인증이 완료") ||
      bodyText.includes("완료되었습니다") ||
      bodyText.includes("인증 성공") ||
      bodyText.includes("가입이 완료")
    ) {
      logger.info({ url: currentUrl }, "LGU+ account: verification confirmed by success text");
      return true;
    }

    // 실패 텍스트
    if (
      bodyText.includes("인증번호가 올바르지") ||
      bodyText.includes("인증번호를 확인") ||
      bodyText.includes("일치하지 않") ||
      bodyText.includes("유효하지 않") ||
      bodyText.includes("오류가 발생")
    ) {
      logger.warn({ url: currentUrl }, "LGU+ account: OTP confirmation failed");
      return false;
    }

    const errCount = await page
      .locator(".error-msg, .err-msg, [class*='error']:visible, [class*='invalid']:visible")
      .count();
    if (errCount > 0) return false;

    return true;
  },
};
