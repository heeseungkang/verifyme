/**
 * LG U+ 계정 포털 본인인증 자동화
 *
 * 대상: https://account.lguplus.com/signup/type → /identification?action=SIGNUP
 *
 * DOM analysis (2026-06-25):
 *   - input[name='userName']         이름 (text)
 *   - input[id='MALE'] / [id='FEMALE']   성별 radio
 *   - input[id='DOMESTIC'] / [id='FOREIGNER'] 내국인 radio
 *   - input[name='birthday']         생년월일 YYYYMMDD (text, placeholder='생년월일 8자리(예: 19940508)')
 *   - input[name='carrier']          통신사 (text, custom dropdown — LGU+ site 기본값 LGU+)
 *   - input[name='phoneNumber']      휴대폰 (tel, maxLen=13, placeholder='010-0000-0000')
 *                                    → fill with 11 raw digits → auto-formats to 010-XXXX-XXXX
 *   - button[class*='e1r0tkjj4']     개별 약관 동의 토글 (4개, aria-checked=false)
 *                                    → click all 4 → SMS 인증하기 버튼 enabled
 *   - button "SMS 인증하기"          class='css-12h2w7p e187x8mb0', disabled until all agreed
 *
 * 지원 통신사: lgu, lgu_mvno
 * params.birthdate : YYMMDD (6자리) 또는 YYYYMMDD (8자리)
 * params.genderDigit: "1"|"3" → 남성, "2"|"4" → 여성
 */

import https from "https";
import type { Page, BrowserContext } from "playwright";
import type { CarrierAutomation, CarrierRequestParams, CarrierCode, RequestOtpHooks } from "./types";
import { browserPool } from "../browser-pool";
import { logger } from "../logger";
import { humanMove, humanClick, humanType, sleep } from "../stealth";
import { solveRecaptchaEnterprise, isCapSolverAvailable } from "../capsolver";
import { isSshTunnelReady } from "../ssh-tunnel";
import { SocksProxyAgent } from "socks-proxy-agent";

const LGU_SIGNUP_URL = "https://account.lguplus.com/signup/type";
const NAV_TIMEOUT  = 45_000;

/**
 * 데스크톱 Windows Chrome 프로파일 (reCAPTCHA v3 Enterprise 대응).
 *
 * 기존 모바일 Samsung 프로파일(순수 JS 인젝션, 신뢰 입력 0건)은 401을 못 뚫었다.
 * reCAPTCHA v3는 마우스 궤적/타이핑 같은 "신뢰 입력 이벤트"를 핵심 신호로 본다.
 * 데스크톱 프로파일은 (1) 사용자가 제공한 우회 문서와 일치하고, (2) 실제 마우스
 * 이동을 가능하게 하며, (3) browser-pool 기본 UA(Windows Chrome) + stealth.ts의
 * ANGLE/Intel WebGL·Win32 platform 과 일관된 지문을 만든다.
 *
 * userAgent/locale/timezone/viewport 는 browser-pool.newContext 기본값(데스크톱
 * Windows Chrome 138, ko-KR, Asia/Seoul, 1280x800)을 그대로 쓰고, 서울 좌표의
 * geolocation 만 추가로 부여한다.
 */
const DESKTOP_LGU_OPTIONS = {
  geolocation: { latitude: 37.5665, longitude: 126.978 }, // 서울시청
  permissions: ["geolocation"],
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
      | "SESSION_EXPIRED"
      | "PORTAL_ERROR",
  ) {
    super(message);
    this.name = "LguAccountError";
  }
}

function expandBirthdate(yymmdd: string): string {
  if (yymmdd.length === 8) return yymmdd;
  const yy = parseInt(yymmdd.slice(0, 2), 10);
  return (yy < 30 ? "20" : "19") + yymmdd;
}

function resolveGender(digit: string | undefined): "MALE" | "FEMALE" {
  return digit === "2" || digit === "4" ? "FEMALE" : "MALE";
}

/**
 * React native input setter — bypasses React's synthetic event system.
 * Required for React-controlled inputs (fill() alone won't update state).
 */
async function reactFill(page: Page, selector: string, value: string): Promise<boolean> {
  return page.evaluate(({ sel, val }) => {
    const el = document.querySelector<HTMLInputElement>(sel);
    if (!el) return false;
    el.focus();
    const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value")?.set;
    if (setter) setter.call(el, val);
    el.dispatchEvent(new Event("input", { bubbles: true }));
    el.dispatchEvent(new Event("change", { bubbles: true }));
    return true;
  }, { sel: selector, val: value });
}

/**
 * JS evaluate click — bypasses Playwright's visibility/scroll checks.
 */
async function jsClick(page: Page, selector: string): Promise<boolean> {
  return page.evaluate((sel) => {
    const el = document.querySelector<HTMLElement>(sel);
    if (!el) return false;
    el.click();
    el.dispatchEvent(new Event("change", { bubbles: true }));
    return true;
  }, selector);
}

/**
 * 버튼 텍스트로 실제 신뢰 클릭(trusted click)을 수행한다.
 * 화면 밖이면 중앙으로 스크롤한 뒤 마우스를 인간답게 이동시켜 좌표 클릭한다.
 * reCAPTCHA v3가 점수화하는 isTrusted=true 이벤트를 생성하는 것이 핵심.
 * 좌표를 못 구하면 false 반환 → 호출 측이 JS 폴백을 쓸 수 있다.
 */
async function realClickByText(
  page: Page,
  text: string,
  exact = false,
): Promise<boolean> {
  const box = await page.evaluate(
    ({ text, exact }) => {
      const btn = Array.from(document.querySelectorAll<HTMLButtonElement>("button")).find((b) => {
        const t = (b.innerText || "").trim();
        return (exact ? t === text : t.includes(text)) && b.offsetParent !== null && !b.disabled;
      });
      if (!btn) return null;
      btn.scrollIntoView({ block: "center", inline: "center" });
      const r = btn.getBoundingClientRect();
      return { x: r.x, y: r.y, w: r.width, h: r.height };
    },
    { text, exact },
  );
  if (!box || box.w === 0 || box.h === 0) return false;
  const tx = box.x + box.w / 2 + (Math.random() * 6 - 3);
  const ty = box.y + box.h / 2 + (Math.random() * 4 - 2);
  await humanMove(page, tx, ty);
  await sleep(60 + Math.random() * 150);
  await page.mouse.down();
  await sleep(30 + Math.random() * 80);
  await page.mouse.up();
  return true;
}

/**
 * Wait for a JS expression to return truthy. Faster than Playwright's waitForSelector
 * when used with complex logic. Throws on timeout.
 */
async function waitForJS(
  page: Page,
  fn: () => unknown,
  timeout = 8_000,
  interval = 150,
): Promise<void> {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    const ok = await page.evaluate(fn).catch(() => false);
    if (ok) return;
    await page.waitForTimeout(interval);
  }
  throw new LguAccountError(`waitForJS timeout: ${fn.toString().slice(0, 80)}`, "TIMEOUT");
}

const CARRIER_OPTION_TEXTS: Record<string, string[]> = {
  lgu:      ["LGU+", "LG U+", "LG유플러스"],
  lgu_mvno: ["LG U+ 알뜰폰", "LGU+ 알뜰폰", "LG U+알뜰폰", "알뜰폰(LGU+)", "LG 알뜰폰"],
};

const LGU_ERROR_PATTERNS = [
  "세션이 만료",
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

async function waitForOtpOrRedirect(
  page: Page,
  startUrl: string,
  timeout: number,
): Promise<{ kind: "otp" | "redirect" | "error" | "session_expired" | "timeout"; message?: string }> {
  const deadline = Date.now() + timeout;
  const otpSels = [
    "input[name='authNum']", "input[name='certNum']", "input[name='otp']",
    "input[name='smsCode']", "input[name='verifyCode']",
    "input[placeholder*='인증번호']", "input[placeholder*='6자리']",
    "[class*='otp'] input", "[class*='auth'] input", "[class*='cert'] input",
  ].join(",");

  while (Date.now() < deadline) {
    const result = await page.evaluate(
      ({ otpSel, patterns, startUrl }) => {
        if (window.location.href !== startUrl) return { kind: "redirect" as const };
        const otp = Array.from(document.querySelectorAll<HTMLElement>(otpSel))
          .find((el) => el.offsetParent !== null || el.getClientRects().length > 0);
        if (otp) return { kind: "otp" as const };
        const text = (document.body?.innerText || "").replace(/\s+/g, " ");
        if (text.includes("세션이 만료")) return { kind: "session_expired" as const, message: "세션이 만료되었습니다" };
        const hit = patterns.find((p: string) => text.includes(p));
        if (hit) {
          const idx = text.indexOf(hit);
          return { kind: "error" as const, message: text.slice(Math.max(0, idx - 40), idx + 80).trim() };
        }
        return { kind: "none" as const };
      },
      { otpSel: otpSels, patterns: LGU_ERROR_PATTERNS, startUrl },
    ).catch(() => ({ kind: "none" as const }));

    if (result.kind !== "none") {
      return result as { kind: "otp" | "redirect" | "error" | "session_expired" | "timeout"; message?: string };
    }
    if (page.url() !== startUrl) return { kind: "redirect" };
    await page.waitForTimeout(400);
  }
  return { kind: "timeout" };
}

export const lguAccountAutomation: CarrierAutomation = {
  carrier: "lgu" as CarrierCode,
  portalId: "lgu_account",

  async requestOtp(
    params: CarrierRequestParams,
    hooks?: RequestOtpHooks,
  ): Promise<{ page: Page; context: BrowserContext }> {
    const { page, context } = await browserPool.newPage(
      undefined,
      undefined,
      DESKTOP_LGU_OPTIONS,
      true, // stealth: comprehensive reCAPTCHA-evasion init script (LGU+ only)
    );
    hooks?.onPage?.(page);

    // Capture the SMS dispatch request/response. The carrier authorises the
    // SMS send purely via the reCaptchaToken in the POST body (no cookie/bearer).
    // When reCAPTCHA v3 Enterprise scores the session too low the server returns
    // 401, which the page surfaces as "세션이 만료되었습니다". Capturing the raw
    // status + token length lets us distinguish anti-bot rejection from a real
    // stale session.
    let smsStatus: number | null = null;
    let smsTokenLen = 0;

    // ── 전체 네트워크 요청 로거 (SMS POST 미발동 원인 추적용) ──
    page.on("request", (req) => {
      const url = req.url();
      const method = req.method();
      // groot-gw 또는 account.lguplus 관련 요청 전부 로깅
      if (url.includes("lguplus") || url.includes("groot") || method === "POST") {
        logger.debug({ method, url: url.slice(0, 120) }, "PAGE REQUEST");
      }
      if (url.includes("/v1/identification/sms")) {
        try {
          smsTokenLen = (JSON.parse(req.postData() || "{}").reCaptchaToken || "").length;
        } catch { /* ignore parse errors */ }
      }
    });
    page.on("response", (res) => {
      const url = res.url();
      if (url.includes("lguplus") || url.includes("groot")) {
        logger.debug({ status: res.status(), url: url.slice(0, 120) }, "PAGE RESPONSE");
      }
      if (url.includes("/v1/identification/sms")) smsStatus = res.status();
    });
    // 페이지 JS 에러 (React onClick 핸들러 오류 등)
    page.on("pageerror", (err) => {
      logger.warn({ err: err.message?.slice(0, 300) }, "PAGE JS ERROR");
    });
    page.on("console", (msg) => {
      if (msg.type() === "error") {
        logger.warn({ text: msg.text()?.slice(0, 300) }, "PAGE CONSOLE ERROR");
      }
    });
    // 정확한 실패 URL 파악 (ERR_TUNNEL_CONNECTION_FAILED 원인 추적)
    // SOCKS5/터널 차단 감지 시 운영자에게 알림 메일 발송 (30분 쿨다운)
    page.on("requestfailed", (req) => {
      const failure = req.failure();
      const reason  = failure?.errorText ?? "unknown";
      const url     = req.url().slice(0, 150);
      logger.warn({ url, reason }, "PAGE REQUEST FAILED");

      if (reason.includes("ERR_TUNNEL_CONNECTION_FAILED") ||
          reason.includes("ERR_PROXY_CONNECTION_FAILED") ||
          reason.includes("ERR_SOCKS_CONNECTION_FAILED")) {
        import("../proxy-alert").then(({ notifyProxyFailure }) => {
          notifyProxyFailure({ carrier: params.carrier ?? "lgu", url, reason }).catch(() => {});
        }).catch(() => {});
      }
    });

    const genderId   = resolveGender(params.genderDigit);
    const birthdate8 = expandBirthdate(params.birthdate);
    const targetCarrierTexts = CARRIER_OPTION_TEXTS[params.carrier] ?? CARRIER_OPTION_TEXTS["lgu"];

    try {
      logger.info(
        { carrier: params.carrier, phone: `****${params.phone.slice(-4)}` },
        "LGU+ account portal: navigating",
      );

      // ── 0. Navigate ────────────────────────────────────────────────────
      hooks?.setStep?.("LGU+ 인증 페이지 접속 중");
      await page.goto(LGU_SIGNUP_URL, { timeout: NAV_TIMEOUT, waitUntil: "domcontentloaded" });

      // DEBUG: capture page state immediately after navigation
      try {
        const fs = await import("fs/promises");
        await page.screenshot({ path: "/tmp/lgu_account_after_nav.png", fullPage: true });
        const html = await page.content();
        await fs.writeFile("/tmp/lgu_account_after_nav.html", html);
        logger.info({ url: page.url(), htmlLen: html.length }, "LGU+ DEBUG: screenshot + HTML saved to /tmp/");
      } catch (dbgErr) { logger.warn({ err: String(dbgErr) }, "LGU+ DEBUG screenshot failed"); }

      // Wait for 확인 button (JS expression — avoids fixed timeout)
      await waitForJS(page, () =>
        Array.from(document.querySelectorAll<HTMLButtonElement>("button"))
          .some((b) => (b.innerText || "").trim() === "확인"),
        10_000,
      );

      // 사람처럼 페이지를 둘러보는 마우스 활동 — reCAPTCHA v3는 페이지 진입 직후의
      // 마우스 궤적/체류 시간을 신뢰 신호로 본다. 클릭 전에 자연스러운 움직임을 만든다.
      await humanMove(page, 320 + Math.random() * 200, 220 + Math.random() * 160);
      await sleep(280 + Math.random() * 320);
      await humanMove(page, 540 + Math.random() * 220, 360 + Math.random() * 160);
      await sleep(220 + Math.random() * 260);

      // ── 1. 확인 클릭 (실제 신뢰 클릭, 실패 시 JS 폴백) ──────────────────
      hooks?.setStep?.("본인인증 방식 선택 중");
      const confirmClicked = await realClickByText(page, "확인", true);
      if (!confirmClicked) {
        await page.evaluate(() => {
          const btn = Array.from(document.querySelectorAll<HTMLButtonElement>("button"))
            .find((b) => (b.innerText || "").trim() === "확인");
          btn?.click();
        });
        logger.debug("LGU+ 확인 클릭: JS 폴백 사용");
      }

      // Wait for identification form
      await waitForJS(page, () => !!document.querySelector("input[name='userName']"), 10_000);
      // Wait for session initialization (/api/auth/session XHR) — identification page
      // fires this on load; without it SMS click returns "세션 만료" (session expired).
      // networkidle on identification page takes only ~500ms.
      await page.waitForLoadState("networkidle", { timeout: 5_000 }).catch(() => {});
      logger.debug({ url: page.url() }, "LGU+ identification form ready + session initialized");

      // ── 2-5. 개인정보 입력 (실제 신뢰 입력 우선, JS 보정 폴백) ─────────
      hooks?.setStep?.("개인정보 입력 중");

      // 이름: 실제 키 입력 (keydown/input 이벤트 생성 — reCAPTCHA 행동 점수 핵심)
      await humanType(page, "input[name='userName']", params.name);
      await sleep(180 + Math.random() * 260);

      // 성별 / 내국인 radio: label 실제 클릭 시도 (커스텀 스타일이면 뒤 JS 폴백이 보정)
      await humanClick(page, `label[for='${genderId}']`, 1_500);
      await sleep(120 + Math.random() * 200);
      await humanClick(page, "label[for='DOMESTIC']", 1_500);
      await sleep(120 + Math.random() * 200);

      // 생년월일: 실제 키 입력
      await humanType(page, "input[name='birthday']", birthdate8);
      await sleep(150 + Math.random() * 220);

      // JS 폴백: 위 실제 입력이 반영되지 않은 항목만 보정 (idempotent — 이미 채워진 값은 건드리지 않음)
      const filled = await page.evaluate(
        ({ name, genderId, birthdate8 }) => {
          const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value")?.set;
          const rSet = (el: HTMLInputElement, val: string) => {
            if (!el) return;
            el.focus();
            if (setter) setter.call(el, val);
            el.dispatchEvent(new Event("input", { bubbles: true }));
            el.dispatchEvent(new Event("change", { bubbles: true }));
          };
          const results: Record<string, boolean> = {};

          // 이름 (비어 있을 때만 보정)
          const nameEl = document.querySelector<HTMLInputElement>("input[name='userName']");
          if (nameEl) { if (!nameEl.value) rSet(nameEl, name); results.name = !!nameEl.value; }

          // 성별 radio (미선택 시에만 클릭)
          const genderEl = document.querySelector<HTMLInputElement>(`input[id='${genderId}'], input[value='${genderId}']`);
          if (genderEl) {
            if (!genderEl.checked) { genderEl.click(); genderEl.dispatchEvent(new Event("change", { bubbles: true })); }
            results.gender = genderEl.checked;
          }

          // 내국인 radio (미선택 시에만 클릭)
          const domesticEl = document.querySelector<HTMLInputElement>("input[id='DOMESTIC'], input[value='DOMESTIC']");
          if (domesticEl) {
            if (!domesticEl.checked) { domesticEl.click(); domesticEl.dispatchEvent(new Event("change", { bubbles: true })); }
            results.national = domesticEl.checked;
          }

          // 생년월일 (비어 있을 때만 보정)
          const birdayEl = document.querySelector<HTMLInputElement>("input[name='birthday']");
          if (birdayEl) { if (!birdayEl.value) rSet(birdayEl, birthdate8); results.birthday = !!birdayEl.value; }

          return results;
        },
        { name: params.name, genderId, birthdate8 },
      );
      logger.debug({ filled }, "LGU+ personal info filled (real input + JS fallback)");

      // ── 6. 통신사 선택 ─────────────────────────────────────────────────
      // DOM analysis: input[name='carrier'] is readOnly (tabIndex=-1).
      // The parent div (css-1heb5w0) contains input + SVG arrow chevron.
      // Click the parent div (via MouseEvent dispatch) to open the custom dropdown.
      hooks?.setStep?.("통신사 선택 중");

      // HTML 분석 결과: 통신사 드롭다운은 input[name='carrier'] 위에 놓인
      // 투명한 button[aria-expanded] 요소가 실제 클릭 대상이다.
      // 이전 코드(input 부모·SVG 클릭)는 이 투명 버튼을 놓쳐 드롭다운이 열리지 않았다.
      const carrierOpened = await page.evaluate(() => {
        // 1순위: aria-label에 "통신사 선택" 포함된 투명 버튼
        const ariaBtn = document.querySelector<HTMLButtonElement>(
          'button[aria-label*="통신사"], button[aria-expanded]',
        );
        if (ariaBtn) {
          ariaBtn.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true }));
          ariaBtn.dispatchEvent(new MouseEvent("click",    { bubbles: true, cancelable: true }));
          return "aria-button";
        }
        // 2순위 폴백: input 부모 컨테이너
        const inp = document.querySelector<HTMLInputElement>("input[name='carrier']");
        if (!inp) return false;
        const container = inp.closest("div");
        if (container) {
          container.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true }));
          container.dispatchEvent(new MouseEvent("click",    { bubbles: true, cancelable: true }));
        }
        return "container-fallback";
      });
      logger.info({ carrierOpened }, "LGU+ carrier dropdown open attempted");
      await page.waitForTimeout(800);

      // 드롭다운 열린 후 실제 옵션 텍스트 로깅 (진단용)
      const dropdownOptions = await page.evaluate(() => {
        // 드롭다운 옵션은 aria-expanded="true" 버튼의 이웃 리스트 또는 role="option" 요소
        const opts = Array.from(document.querySelectorAll<HTMLElement>(
          '[role="option"], [role="listbox"] li, ul[class] li',
        )).filter((el) => el.offsetParent !== null);
        return opts.map((el) => (el.innerText ?? el.textContent ?? "").trim()).filter(Boolean).slice(0, 20);
      });
      logger.info({ dropdownOptions }, "LGU+ carrier dropdown options (visible)");

      // Find and click matching carrier option from the opened dropdown
      const carrierClicked = await page.evaluate((texts) => {
        // Search all visible leaf elements for matching carrier text
        const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_ELEMENT);
        while (walker.nextNode()) {
          const el = walker.currentNode as HTMLElement;
          if (!el.offsetParent) continue;
          if (el.children.length > 0) continue; // leaf nodes only
          const t = (el.innerText ?? el.textContent ?? "").trim();
          if (texts.some((target: string) => t === target || t.includes(target.replace("알뜰폰", "알뜰")))) {
            el.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
            return t;
          }
        }
        return null;
      }, targetCarrierTexts);

      if (carrierClicked) {
        logger.debug({ carrier: params.carrier, text: carrierClicked }, "LGU+ carrier selected via dropdown option");
      } else {
        // Carrier field shows LGU+ by default on LGU+ domain (readonly).
        // For lgu_mvno, if dropdown open failed, log warning and proceed.
        logger.warn({ carrier: params.carrier, targetCarrierTexts }, "LGU+ carrier dropdown option not found — using current value");
      }
      const carrierVal = await page.evaluate(
        () => (document.querySelector<HTMLInputElement>("input[name='carrier']"))?.value ?? "",
      );
      logger.debug({ carrierVal }, "LGU+ carrier field value");

      // ── 7. 휴대폰 번호 입력 ───────────────────────────────────────────
      // input[name='phoneNumber'], type=tel, maxLen=13, placeholder='010-0000-0000'
      // 실제 키 입력 시 입력값이 자동으로 010-XXXX-XXXX 로 포매팅된다.
      hooks?.setStep?.("휴대폰 번호 입력 중");

      // 실제 키 입력 우선 (신뢰 입력 이벤트), 값 미반영 시 reactFill/locator 폴백
      await humanType(page, "input[name='phoneNumber']", params.phone);
      await sleep(150 + Math.random() * 220);
      const phoneOk = await page.evaluate(
        () => ((document.querySelector<HTMLInputElement>("input[name='phoneNumber']"))?.value ?? "").replace(/\D/g, "").length >= 10,
      );
      if (!phoneOk) {
        const phoneFilled = await reactFill(page, "input[name='phoneNumber']", params.phone);
        if (!phoneFilled) {
          for (const sel of [
            "input[name='phoneNumber']", "input[type='tel']",
            "input[name='mblNum']", "input[name='phoneNum']",
          ]) {
            try {
              const el = page.locator(sel).first();
              await el.waitFor({ state: "visible", timeout: 2_000 });
              await el.click();
              await el.fill(params.phone);
              logger.debug({ sel }, "LGU+ phone filled via Playwright locator");
              break;
            } catch { /* try next */ }
          }
        }
        logger.debug("LGU+ phone: JS 폴백 사용 (실제 타이핑 미반영)");
      } else {
        logger.debug("LGU+ phone filled via real typing");
      }

      // ── 8. 전체동의 ────────────────────────────────────────────────────
      // 4 individual toggle buttons (class *e1r0tkjj4, aria-checked=false)
      // Clicking all 4 enables the SMS button. Confirmed by DOM analysis.
      hooks?.setStep?.("동의 항목 선택 중");

      // 실제 신뢰 클릭으로 각 동의 토글을 누른다 (좌표 클릭). 위치를 못 구하면 JS 폴백.
      const agreeBoxes: { x: number; y: number; w: number; h: number }[] = await page.evaluate(() => {
        const btns = Array.from(document.querySelectorAll<HTMLButtonElement>("button")).filter(
          (el) => el.offsetParent !== null && (el.className || "").toString().includes("e1r0tkjj4"),
        );
        return btns.map((b) => {
          b.scrollIntoView({ block: "center" });
          const r = b.getBoundingClientRect();
          return { x: r.x, y: r.y, w: r.width, h: r.height };
        });
      });
      for (const b of agreeBoxes) {
        if (b.w === 0 || b.h === 0) continue;
        await humanMove(page, b.x + b.w / 2 + (Math.random() * 4 - 2), b.y + b.h / 2 + (Math.random() * 4 - 2));
        await sleep(80 + Math.random() * 160);
        await page.mouse.down();
        await sleep(25 + Math.random() * 70);
        await page.mouse.up();
        await sleep(120 + Math.random() * 220);
      }

      // JS 폴백: 실제 클릭으로 토글되지 않은(aria-checked=false) 동의 항목 보정
      const agreementCount = await page.evaluate(() => {
        const btns = Array.from(document.querySelectorAll<HTMLButtonElement>("button"))
          .filter((el) => {
            if (!el.offsetParent) return false;
            if (!(el.className || "").toString().includes("e1r0tkjj4")) return false;
            return el.getAttribute("aria-checked") !== "true"; // 이미 체크된 건 건드리지 않음
          });
        btns.forEach((b) => b.click());
        return btns.length;
      });

      if (agreementCount === 0) {
        // Fallback: aria-checked=false buttons
        const ariaFallback = await page.evaluate(() => {
          const btns = Array.from(
            document.querySelectorAll<HTMLButtonElement>("button[aria-checked='false']"),
          ).filter((el) => el.offsetParent !== null);
          btns.forEach((b) => b.click());
          return btns.length;
        });
        logger.debug({ ariaFallback }, "LGU+ agreements: aria-checked fallback");
      } else {
        logger.debug({ agreementCount }, "LGU+ agreements checked via e1r0tkjj4 buttons");
      }

      // Wait for SMS button to become enabled (max 3s)
      await waitForJS(page, () => {
        const sms = Array.from(document.querySelectorAll<HTMLButtonElement>("button"))
          .find((b) => (b.innerText || "").trim().includes("SMS 인증하기"));
        return sms !== undefined && !sms.disabled;
      }, 3_000, 100).catch(() => {
        logger.warn("LGU+ SMS button still disabled after agreements — proceeding anyway");
      });

      // ── 8.5 CapSolver — SMS POST 네트워크 인터셉트로 토큰 교체 ────────
      // execute() 캐시·타이밍 문제를 완전히 우회하는 방법:
      // SMS 발송 POST가 실제로 전송되기 직전에 Playwright route로 가로채
      // reCaptchaToken 필드를 CapSolver가 해결한 높은 점수 토큰으로 교체한다.
      // (siteKey: 6Ld4fggp..., action "login" — 이전 런타임 인터셉트로 확인된 실제 값)
      if (isCapSolverAvailable() && !process.env.SKIP_CAPTCHA_SOLVER) {
        hooks?.setStep?.("reCAPTCHA 우회 토큰 준비 중 (CapSolver)");

        // SSH 터널 활성 상태 로깅 (정보용)
        const sshActive = isSshTunnelReady();
        logger.info({ sshActive }, "CapSolver: SSH 터널 상태 확인");

        // ── 토큰 선행 해결 (백그라운드) ──────────────────────────────────────
        // SSH 터널 여부와 무관하게 항상 2captcha/CapSolver로 토큰을 교체한다.
        //
        // 전략: SSH 터널은 reCAPTCHA execute()가 완료되게 하는 역할만 하고,
        //       실제 토큰은 SOCKS5_PROXY_URL(KT 주거용 IP)을 통해 외부 서비스로
        //       발급받아 사용한다. 브라우저 자체 생성 토큰은 게이트웨이 서버 IP
        //       (데이터센터 대역)에서 발급되므로 점수가 낮다.
        //
        // ⚠️  await 하지 않고 Promise를 저장한다. await하면 SMS 버튼 클릭이
        //     2captcha 폴링(최대 120s) 동안 차단되어 POST 자체가 발생하지 않는다.
        //     SMS POST가 intercept되는 시점에 intercept 핸들러가 이 Promise를
        //     await 해서 완료 후 교체한다.
        const currentPageUrl = page.url();
        logger.info({ pageUrl: currentPageUrl, sshActive }, "CapSolver: 토큰 선행 해결 백그라운드 시작");
        const presolvePromise: Promise<string | null> = solveRecaptchaEnterprise(
          currentPageUrl,
          "6Ld4fggpAAAAAODGMQpX_Par556OowCjPfiJxNdf",
          "login",
          0.7,
        ).then((t) => {
          logger.info({ tokenLen: t.length }, "CapSolver: 토큰 선행 해결 완료 (백그라운드)");
          return t;
        }).catch((capErr) => {
          logger.warn({ err: String(capErr) }, "CapSolver: 토큰 선행 해결 실패 — intercept에서 실시간 재시도");
          return null;
        });

        await page
          .route("**/v1/identification/sms", async (route, request) => {
            let body: Record<string, unknown> = {};
            try { body = JSON.parse(request.postData() ?? "{}"); } catch { /* ignore */ }
            const origLen = String(body.reCaptchaToken ?? "").length;
            const hdrs = request.headers();
            logger.info(
              { origTokenLen: origLen, url: request.url(), referer: hdrs["referer"] },
              "CapSolver: SMS POST 인터셉트",
            );

            // ── 진단 모드: SKIP_CAPTCHA_SOLVER=1 이면 브라우저 자체 토큰 그대로 통과 ──
            if (process.env.SKIP_CAPTCHA_SOLVER === "1") {
              logger.info({ origTokenLen: origLen }, "SKIP_CAPTCHA_SOLVER=1 — 브라우저 자체 토큰 통과 (진단 모드)");
              smsTokenLen = origLen;
              await route.continue();
              return;
            }

            // ── 선행 해결 결과 대기 → 토큰 교체 ────────────────────────────
            // 선행 해결이 이미 완료됐으면 즉시 반환, 아직 폴링 중이면 여기서 기다린다.
            const presolvedToken = await presolvePromise;
            if (presolvedToken) {
              body.reCaptchaToken = presolvedToken;
              smsTokenLen = presolvedToken.length;
            } else {
              // 선행 실패 시 intercept 내에서 실시간 해결 재시도
              try {
                const newToken = await solveRecaptchaEnterprise(
                  page.url(),
                  "6Ld4fggpAAAAAODGMQpX_Par556OowCjPfiJxNdf",
                  "login",
                  0.7,
                );
                body.reCaptchaToken = newToken;
                smsTokenLen = newToken.length;
                logger.info({ newTokenLen: newToken.length, source: "realtime" }, "CapSolver: 실시간 토큰 교체 완료");
              } catch (capErr2) {
                logger.warn({ err: String(capErr2) }, "CapSolver: 실시간 해결도 실패 — 원본 유지");
                smsTokenLen = origLen;
              }
            }

            // ── route.abort() → Node.js https 직접 전송 (Playwright TLS 지문 우회) ──
            // Chrome TLS fingerprint는 Cloudflare Bot Management에서 Playwright로
            // 식별될 수 있다. Node.js https + SocksProxyAgent를 통해 SSH 터널(한국 IP)로
            // 직접 POST → 브라우저 자동화 지문 없이 순수 HTTP 요청.
            const finalToken = String(body.reCaptchaToken ?? "");
            const reqBodyStr = JSON.stringify(body);

            const sendHeaders: Record<string, string> = { ...hdrs };
            delete sendHeaders["content-length"];
            delete sendHeaders["transfer-encoding"];

            logger.info(
              { tokenLen: finalToken.length, source: presolvedToken ? "presolved" : "original", method: "node-https-socks5" },
              "CapSolver: 토큰 교체 완료 — Node.js https + SocksProxyAgent (route.abort)",
            );

            // 브라우저 요청을 중단하고 Node.js 직접 전송
            await route.abort();

            const sshLocalPort = Number(process.env.SSH_TUNNEL_LOCAL_PORT || "11080");
            const proxyUrl = isSshTunnelReady()
              ? `socks5://127.0.0.1:${sshLocalPort}`
              : (process.env.SOCKS5_PROXY_URL ?? null);

            try {
              const agent = proxyUrl ? new SocksProxyAgent(proxyUrl) : undefined;
              const bodyBuf = Buffer.from(reqBodyStr, "utf8");
              const directStatus = await new Promise<number>((resolve, reject) => {
                const req = https.request(
                  {
                    hostname: "groot-gw.account.lguplus.com",
                    port: 443,
                    path: "/v1/identification/sms",
                    method: "POST",
                    headers: {
                      ...sendHeaders,
                      "content-type": "application/json",
                      "content-length": bodyBuf.length.toString(),
                    },
                    agent,
                  },
                  (res) => {
                    let txt = "";
                    res.on("data", (c: Buffer) => { txt += c.toString(); });
                    res.on("end", () => {
                      logger.info(
                        { status: res.statusCode, headers: res.headers, body: txt.slice(0, 400) },
                        "LGU+ SMS 응답 (Node.js 직접)",
                      );
                      resolve(res.statusCode ?? 0);
                    });
                  },
                );
                req.on("error", (e: Error) => {
                  logger.warn({ err: String(e) }, "LGU+ SMS Node.js 직접 요청 에러");
                  reject(e);
                });
                req.setTimeout(20_000, () => {
                  req.destroy(new Error("SMS POST timeout"));
                });
                req.write(bodyBuf);
                req.end();
              });
              smsStatus = directStatus;
            } catch (fetchErr) {
              logger.warn({ err: String(fetchErr) }, "LGU+ SMS Node.js 직접 전송 실패");
              smsStatus = 0;
            }
          })
          .catch((e) => logger.warn({ err: String(e) }, "LGU+ CapSolver route 설치 실패"));

        // SMS 응답 전체 로깅 (헤더 + 바디, 에러 원인 파악용)
        page.on("response", async (res) => {
          if (res.url().includes("/v1/identification/sms")) {
            try {
              const hdrs = res.headers();
              const txt = await res.text().catch(() => "(read error)");
              logger.info(
                { status: res.status(), headers: hdrs, body: txt.slice(0, 800) },
                "LGU+ SMS 응답 전체",
              );
            } catch { /* ignore */ }
          }
        });

        // SMS 요청 전체 로깅 (교체 후 최종 바디 확인)
        page.on("request", (req) => {
          if (req.url().includes("/v1/identification/sms")) {
            try {
              const hdrs = req.headers();
              const raw = req.postData() ?? "";
              let bodyPreview: Record<string, unknown> = {};
              try { bodyPreview = JSON.parse(raw); } catch { /* ignore */ }
              // 토큰은 앞 50자만 출력
              if (typeof bodyPreview.reCaptchaToken === "string") {
                bodyPreview.reCaptchaToken = (bodyPreview.reCaptchaToken as string).slice(0, 50) + "...";
              }
              logger.info(
                { url: req.url(), method: req.method(), headers: hdrs, bodyPreview },
                "LGU+ SMS 요청 전체 (route 통과 후)",
              );
            } catch { /* ignore */ }
          }
        });

        logger.info("LGU+ CapSolver SMS 인터셉트 라우트 설치 완료");
      }

      // ── 9. SMS 인증하기 클릭 ──────────────────────────────────────────
      // reCAPTCHA v3는 토큰을 이 클릭 직전/직후에 생성하므로, 가장 중요한
      // 신뢰 클릭이다. 실제 마우스 클릭을 우선하고 실패 시 JS 폴백을 쓴다.
      hooks?.setStep?.("SMS 인증 요청 중");
      const urlBefore = page.url();
      await sleep(300 + Math.random() * 400); // 제출 전 잠깐 멈칫 (사람다운 호흡)

      const smsRealClicked = await realClickByText(page, "SMS 인증하기", false);
      const smsClicked = smsRealClicked || await page.evaluate(() => {
        const sms = Array.from(document.querySelectorAll<HTMLButtonElement>("button"))
          .find((b) => (b.innerText || "").trim().includes("SMS 인증하기") && !b.disabled);
        if (sms) { sms.click(); return true; }
        return false;
      });

      if (!smsClicked) {
        // Fallback: try even if disabled (some sites ignore disabled state)
        await page.evaluate(() => {
          const sms = Array.from(document.querySelectorAll<HTMLButtonElement>("button"))
            .find((b) => (b.innerText || "").trim().includes("SMS 인증하기"));
          sms?.click();
        });
        logger.warn("LGU+ SMS 인증하기: clicked disabled button as fallback");
      }

      logger.info({ url: urlBefore }, "LGU+ SMS 인증하기 clicked — waiting for OTP");

      // DEBUG: capture page state after SMS click
      try {
        const fs = await import("fs/promises");
        await page.screenshot({ path: "/tmp/lgu_after_sms_click.png", fullPage: true });
        const html2 = await page.content();
        await fs.writeFile("/tmp/lgu_after_sms_click.html", html2);
        const buttons = await page.evaluate(() =>
          Array.from(document.querySelectorAll("button"))
            .map((b) => ({ text: (b as HTMLButtonElement).innerText?.trim(), disabled: (b as HTMLButtonElement).disabled, cls: (b as HTMLButtonElement).className?.toString().slice(0, 40) }))
        );
        logger.info({ url: page.url(), htmlLen: html2.length, buttons }, "LGU+ DEBUG: post-SMS-click screenshot + HTML saved");
      } catch (dbgErr) { logger.warn({ err: String(dbgErr) }, "LGU+ DEBUG post-SMS screenshot failed"); }

      // ── 10. OTP 발송 확인 ─────────────────────────────────────────────
      // CapSolver 사용 시 토큰 획득(~20-30초) + SMS 응답 대기 여유 확보
      const otpTimeout = isCapSolverAvailable() ? 90_000 : 25_000;
      const outcome = await waitForOtpOrRedirect(page, urlBefore, otpTimeout);

      // Anti-bot rejection: groot-gw /v1/identification/sms returns 401 when
      // reCAPTCHA v3 Enterprise scores the automated session too low. The page
      // shows "세션이 만료되었습니다", but the real cause is anti-bot scoring —
      // not a stale session. A retry or carrier-specific fallback page CANNOT
      // recover from this; surfacing CAPTCHA prevents wasted fallback attempts.
      if (smsStatus === 401) {
        logger.error(
          { carrier: params.carrier, smsStatus, reCaptchaTokenLen: smsTokenLen },
          "LGU+ SMS rejected with 401 — reCAPTCHA v3 anti-bot score too low (token issued but server rejected)",
        );
        throw new LguAccountError(
          "LGU+ SMS 발송 거부 (401) — reCAPTCHA v3 안티봇 차단으로 추정됩니다 (토큰은 정상 발급됨)",
          "CAPTCHA",
        );
      }

      if (outcome.kind === "session_expired") {
        logger.warn(
          { carrier: params.carrier, smsStatus, reCaptchaTokenLen: smsTokenLen },
          "LGU+ session-expired popup without a 401 SMS response",
        );
        throw new LguAccountError(
          "LGU+ 세션이 만료되었습니다 — 페이지를 새로 불러와야 합니다",
          "SESSION_EXPIRED",
        );
      }
      if (outcome.kind === "error") {
        throw new LguAccountError(outcome.message ?? "LGU+ 포털 오류", "PORTAL_ERROR");
      }
      if (outcome.kind === "timeout") {
        throw new LguAccountError("SMS 인증 후 응답이 없습니다 — 정보를 확인해주세요", "TIMEOUT");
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

    const otpSelectors = [
      "input[name='authNum']", "input[name='certNum']", "input[name='otp']",
      "input[name='smsCode']", "input[name='verifyCode']", "input[name='authCode']",
      "input[placeholder*='인증번호']", "input[placeholder*='6자리']",
      "[class*='otp'] input", "[class*='auth'] input", "[class*='cert'] input",
    ];

    const otpFilled = await page.evaluate(({ sels, code }) => {
      const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value")?.set;
      for (const sel of sels) {
        const el = document.querySelector<HTMLInputElement>(sel);
        if (el && (el.offsetParent !== null || el.getClientRects().length > 0)) {
          el.focus();
          if (setter) setter.call(el, code);
          el.dispatchEvent(new Event("input", { bubbles: true }));
          el.dispatchEvent(new Event("change", { bubbles: true }));
          return true;
        }
      }
      return false;
    }, { sels: otpSelectors, code });

    if (!otpFilled) {
      logger.warn("LGU+ confirmOtp: OTP input not found");
      return false;
    }

    await page.waitForTimeout(600);

    // Click confirm button
    const confirmClicked = await page.evaluate(() => {
      const candidates = Array.from(document.querySelectorAll<HTMLButtonElement>("button"))
        .filter((b) => b.offsetParent !== null && !b.disabled);
      const confirm = candidates.find((b) => {
        const t = (b.innerText || "").trim();
        return t === "확인" || t === "인증확인" || t === "확인하기" || t === "완료" || t === "인증";
      });
      if (confirm) { confirm.click(); return true; }
      // Last resort: submit button
      const submit = document.querySelector<HTMLButtonElement>("button[type='submit']");
      if (submit && !submit.disabled) { submit.click(); return true; }
      return false;
    });

    if (!confirmClicked) {
      logger.warn("LGU+ confirmOtp: confirm button not found");
    }

    await page.waitForTimeout(1_500);

    const finalUrl = page.url();
    const success = await page.evaluate(({ start }) => {
      if (window.location.href !== start) return true;
      const text = (document.body?.innerText || "").replace(/\s+/g, " ");
      return text.includes("완료") || text.includes("성공") || text.includes("인증되었") ||
             text.includes("가입완료") || text.includes("인증 완료");
    }, { start: urlBefore });

    logger.info({ finalUrl, success }, "LGU+ OTP confirm result");
    return success;
  },
};
