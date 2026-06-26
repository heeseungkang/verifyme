/**
 * SKT 공인알림문자 포털 본인인증 자동화
 *
 * 대상: https://mpost.sktelecom.com/logIn
 *
 * DOM 분석 (2026-06-26):
 *   폼: #divSmsCertify > form#frmSmsCertify
 *   - #name           성명
 *   - #frnYn          내/외국인 select (Y=내국인, N=외국인)
 *   - #ssnoFronBrdt   생년월일 YYYYMMDD 8자리
 *   - #sexClcd        성별코드 hidden (1=남, 2=여)
 *   - #radioMen1      남 라디오
 *   - #radioGirl1     여 라디오
 *   - #imgCaptchaS    캡차 이미지 (src=/captchaImg.do)
 *   - #iptCaptchaS    캡차 입력 (최대 6자리)
 *   - reloadCaptchaS()캡차 새로고침
 *   - #celpNum        휴대폰번호 (하이픈 없이)
 *   - #certAllCheck1  전체 동의 (id에 숫자 1 포함; certCheck5~8 개별 필수 약관)
 *   - #certReq        인증요청 버튼 → memEntrAtagDiable() → fnSmsReq(...)
 *   - #ctifNo         OTP 입력
 *   - OTP 확인: factorSmsAuthConfNew('frmSmsCertify', 'certCheck')
 *   - 인증 AJAX: /logIn/smsCerfCertify.ajax
 *
 * 캡차: GROQ Vision API (llama-3.2-11b-vision-preview)
 *   환경변수: GROQ_API_KEY
 *   캡차 오류 시 최대 MAX_CAPTCHA_TRIES 회 재시도
 *
 * 프록시: SOCKS5_PROXY_URL (한국 거주용 IP)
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
const MAX_CAPTCHA_TRIES = 6; // GROQ→Gemini→OpenAI 각 2회씩
const NAV_TIMEOUT = 40_000;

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

const CAPTCHA_PROMPT = "이 보안문자 이미지에 있는 문자를 읽어주세요. 숫자와 영문자만 포함합니다. 해당 문자만 답하고 다른 설명은 하지 마세요.";

/** GROQ Vision API로 캡차 이미지 텍스트 추출 */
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

/** Google Gemini Vision API로 캡차 이미지 텍스트 추출 */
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

/** OpenAI Vision API로 캡차 이미지 텍스트 추출 */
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

/** 지정 솔버로 캡차 풀기 */
async function solveCaptcha(imageBuffer: Buffer, solver: CaptchaSolver): Promise<string> {
  if (solver === "gemini") return solveCaptchaWithGemini(imageBuffer);
  if (solver === "openai") return solveCaptchaWithOpenAI(imageBuffer);
  return solveCaptchaWithGroq(imageBuffer);
}

/** 에러 메시지 분류 */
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

    const { page, context } = await browserPool.newPage();
    hooks?.onPage?.(page);
    hooks?.setStep?.("mpost.sktelecom.com 접속 중");

    // ── dialog 이벤트 캡처 ────────────────────────────────────────────
    let dialogMsg = "";
    page.on("dialog", async (dialog) => {
      const msg = dialog.message();
      logger.info({ msg }, "SKT mpost: dialog");
      dialogMsg = msg;
      await dialog.accept();
    });

    // ── 페이지 로드 ───────────────────────────────────────────────────
    try {
      await page.goto(SKT_MPOST_URL, {
        timeout: NAV_TIMEOUT,
        waitUntil: "domcontentloaded",
      });
    } catch (e) {
      await context.close().catch(() => {});
      throw new SktMpostError(`페이지 로드 실패: ${e}`, "PAGE_ERROR");
    }
    await sleep(1200);

    hooks?.setStep?.("정보 입력 중");

    // ── SMS 탭 확인 (기본 탭이 SMS여야 함) ───────────────────────────
    // #divSmsCertify가 보이는지 확인
    const smsVisible = await page
      .locator("#divSmsCertify")
      .isVisible()
      .catch(() => false);
    if (!smsVisible) {
      // SMS 탭 버튼 클릭 시도
      await page
        .locator("a:has-text('SMS'), button:has-text('SMS'), [onclick*=\"sms\"]")
        .first()
        .click()
        .catch(() => {});
      await sleep(600);
    }

    // ── 성명 ─────────────────────────────────────────────────────────
    await page.fill("#divSmsCertify #name", name);
    await sleep(150);

    // ── 내/외국인 (내국인 고정) ───────────────────────────────────────
    await page.selectOption("#divSmsCertify #frnYn", "Y").catch(() => {});
    await sleep(100);

    // ── 생년월일 ─────────────────────────────────────────────────────
    await page.fill("#divSmsCertify #ssnoFronBrdt", birthday8);
    await sleep(150);

    // ── 성별 라디오 & sexClcd hidden 필드 ────────────────────────────
    if (sexClcd === "1") {
      await page.check("#radioMen1").catch(() => {});
    } else {
      await page.check("#radioGirl1").catch(() => {});
    }
    await page.evaluate((v) => {
      const el = document.getElementById("sexClcd") as HTMLInputElement | null;
      if (el) el.value = v;
    }, sexClcd);
    await sleep(100);

    // ── 전화번호 ─────────────────────────────────────────────────────
    await page.fill("#divSmsCertify #celpNum", phone);
    await sleep(200);

    // ── 전체 동의 ────────────────────────────────────────────────────
    hooks?.setStep?.("약관 동의");
    // 실제 mpost DOM(2026-06 확인): 전체동의 체크박스 id="certAllCheck1"
    // (이전 코드의 "certAllCheck"는 존재하지 않아 동의 로직이 전부 무력화됐었음),
    // 개별 필수 약관 id="certCheck5"~"certCheck8" (name="certCheck").
    // label[for=certAllCheck1] 클릭이 onclick 핸들러를 트리거해 전체가 체크된다.
    const SKT_REQUIRED_CHECKS = ["certCheck5", "certCheck6", "certCheck7", "certCheck8"];
    await page.click("label[for='certAllCheck1']").catch(() => {});
    await sleep(400);

    // 검증: 개별 필수 약관이 모두 체크됐는지 확인
    const agreeChecked = await page
      .evaluate(
        (ids) =>
          ids.every((id) => (document.getElementById(id) as HTMLInputElement | null)?.checked),
        SKT_REQUIRED_CHECKS,
      )
      .catch(() => false);

    // 폴백: 전체동의 체크박스 직접 클릭 → 그래도 안 되면 개별 라벨 클릭
    if (!agreeChecked) {
      await page.click("#certAllCheck1", { force: true }).catch(() => {});
      await sleep(200);
      for (const id of SKT_REQUIRED_CHECKS) {
        const unchecked = await page
          .evaluate((cid) => !(document.getElementById(cid) as HTMLInputElement | null)?.checked, id)
          .catch(() => false);
        if (unchecked) {
          await page.click(`label[for='${id}']`, { force: true }).catch(() => {});
          await sleep(120);
        }
      }
    }
    await sleep(200);

    // ── 캡차 해결 루프 ──────────────────────────────────────────────
    // 솔버 순서: GROQ → Gemini (불일치 1회) → OpenAI (불일치 2회)
    // 불일치 dialog가 오면 솔버를 업그레이드하고 캡차를 새로 받아 재시도
    let captchaSolved = false;
    let otpSent = false;
    let currentSolver: CaptchaSolver = "groq";
    let captchaMismatchCount = 0; // 불일치 dialog 누적 횟수

    for (let attempt = 1; attempt <= MAX_CAPTCHA_TRIES; attempt++) {
      hooks?.setStep?.(`캡차 해결 중 (${attempt}/${MAX_CAPTCHA_TRIES}, solver=${currentSolver})`);

      // 캡차 이미지 새로고침 (1회차 제외)
      if (attempt > 1) {
        await page
          .evaluate(() => {
            if (typeof (window as unknown as Record<string, unknown>).reloadCaptchaS === "function") {
              (window as unknown as Record<string, () => void>).reloadCaptchaS();
            }
          })
          .catch(() => {});
        await sleep(1000);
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

      // 캡차 입력 — JS로 직접 value 설정 + input/change 이벤트 dispatch
      // (fill()은 hidden 요소 혼재 시 또는 framework-managed input에서 실패할 수 있음)
      const captchaFilled = await page.evaluate((text) => {
        // divSmsCertify 안의 iptCaptchaS 입력란 중 visible한 것 선택
        const candidates = Array.from(
          document.querySelectorAll<HTMLInputElement>("#divSmsCertify input[name='iptCaptchaS']")
        );
        const target = candidates.find(
          (el) => el.type !== "hidden" && el.offsetParent !== null
        ) ?? candidates[0];
        if (!target) return false;
        target.focus();
        target.value = text;
        target.dispatchEvent(new Event("input",  { bubbles: true }));
        target.dispatchEvent(new Event("change", { bubbles: true }));
        target.dispatchEvent(new KeyboardEvent("keyup", { bubbles: true }));
        return true;
      }, captchaText);

      if (!captchaFilled) {
        // 폴백: Playwright fill
        await page
          .locator("#divSmsCertify input[name='iptCaptchaS']")
          .first()
          .fill(captchaText)
          .catch(() => {});
      }
      await sleep(200);

      // ── 제출 전 불변식 검증: 동의/캡차가 실제로 적용됐는지 확인 ──────
      // (이 흐름의 원래 버그가 "동의·캡차 없이 OTP 요청"이었으므로 빠르게 실패시켜
      //  잘못된 요청이 SKT로 나가는 것을 막는다.)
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
        await page.click("label[for='certAllCheck1']", { force: true }).catch(() => {});
        await sleep(300);
        const reAgreed = await page
          .evaluate(
            (ids) => ids.every((id) => (document.getElementById(id) as HTMLInputElement | null)?.checked),
            SKT_REQUIRED_CHECKS,
          )
          .catch(() => false);
        if (!reAgreed) {
          await context.close().catch(() => {});
          throw new SktMpostError("필수 약관 동의 적용 실패", "AGREEMENT_FAILED");
        }
      }

      if (!preSubmit.captchaValue) {
        logger.warn({ attempt }, "SKT mpost: 캡차 입력값 비어있음 — 재시도");
        continue;
      }

      // ── OTP 요청 AJAX 응답 캡처 ─────────────────────────────────
      // /logIn/*.ajax 만 잡음 — /commUtil/** 는 캡차 이미지도 포함되어 중복 충돌 발생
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

      // 인증요청 버튼 클릭
      await page.click("#certReq");

      // 버튼 onclick이 memEntrAtagDiable()만 호출하는 경우 fnSmsReq를 직접 실행
      await sleep(800);
      const otpFieldActive = await page.evaluate(() => {
        const el = document.getElementById("ctifNo") as HTMLInputElement | null;
        return el && !el.disabled && (el.value !== undefined);
      });
      if (!otpFieldActive) {
        // 직접 fnSmsReq 실행 시도
        await page
          .evaluate(() => {
            const w = window as unknown as Record<string, (...args: string[]) => void>;
            if (typeof w.fnSmsReq === "function") {
              w.fnSmsReq("frmSmsCertify", "certCheck", "N", "Y");
            }
          })
          .catch(() => {});
      }

      // 응답 대기 (최대 15초)
      const deadline = Date.now() + 15_000;
      while (Date.now() < deadline) {
        await sleep(400);

        // ── 캡차 불일치 감지 공통 처리 헬퍼 ───────────────────────────
        const handleCaptchaMismatch = async (source: string) => {
          captchaMismatchCount++;
          if (captchaMismatchCount === 1 && currentSolver === "groq") {
            currentSolver = "gemini";
            logger.info({ attempt, source }, "SKT mpost: 캡차 불일치 — Gemini로 솔버 전환");
          } else if (captchaMismatchCount >= 2 && currentSolver !== "openai") {
            currentSolver = "openai";
            logger.info({ attempt, source }, "SKT mpost: 캡차 불일치 반복 — OpenAI로 솔버 전환");
          }
          await page.unroute("**/logIn/*.ajax", routeHandler).catch(() => {});
        };

        // ── 네이티브 dialog 에러 처리 ────────────────────────────────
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
            await handleCaptchaMismatch("native-dialog");
            break; // 다음 attempt에서 새 솔버로 재시도
          }

          // 그 외 오류 (SKT 가입자 아님 등) → 즉시 실패
          await page.unroute("**/logIn/*.ajax", routeHandler).catch(() => {});
          await context.close().catch(() => {});
          throw classifyMsg(msg);
        }

        // ── HTML 커스텀 팝업 감지 ────────────────────────────────────
        // SKT mpost 일부 버전은 window.alert 대신 커스텀 모달을 사용한다.
        // body 텍스트에 불일치 메시지가 보이면 "확인" 버튼을 클릭하고 재시도.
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
          // 팝업의 "확인" 버튼 클릭 — 여러 패턴 시도
          const clicked = await page
            .evaluate(() => {
              // 팝업/모달 안에서 "확인"이라는 텍스트를 가진 버튼을 찾아 클릭
              const btns = Array.from(document.querySelectorAll<HTMLButtonElement>("button, a.btn, input[type='button']"));
              const confirmBtn = btns.find(
                (el) => el.innerText?.trim() === "확인" || el.value === "확인",
              );
              if (confirmBtn) { confirmBtn.click(); return true; }
              return false;
            })
            .catch(() => false);

          if (!clicked) {
            // Playwright 폴백
            await page.click("button:has-text('확인')").catch(() => {});
          }
          await sleep(400);
          await handleCaptchaMismatch("html-popup");
          break;
        }

        // OTP 타이머 시작 확인 (#timer 가 활성화되거나 #ctifNo가 입력 가능)
        const timerActive = await page.evaluate(() => {
          const timer = document.getElementById("timer");
          const ctifNo = document.getElementById("ctifNo") as HTMLInputElement | null;
          return (timer && timer.textContent && timer.textContent.trim() !== "") ||
            (ctifNo && !ctifNo.disabled && ctifNo.offsetParent !== null);
        });

        if (timerActive) {
          logger.info({ attempt }, "SKT mpost: OTP 타이머 시작 — SMS 발송 성공");
          captchaSolved = true;
          otpSent = true;
          await page.unroute("**/logIn/*.ajax", routeHandler).catch(() => {});
          break;
        }

        // AJAX 응답이 왔고 성공 코드인 경우
        if (ajaxResult !== null) {
          const r = ajaxResult;
          ajaxResult = null;
          const rc = String(r["resultCd"] ?? r["code"] ?? r["result"] ?? "");
          if (rc === "00" || rc === "0" || rc === "success") {
            logger.info({ attempt, rc }, "SKT mpost: OTP 요청 성공 (AJAX)");
            captchaSolved = true;
            otpSent = true;
          } else {
            logger.warn({ attempt, r }, "SKT mpost: OTP 요청 실패 (AJAX)");
          }
          await page.unroute("**/logIn/*.ajax", routeHandler).catch(() => {});
          if (otpSent) break;
          // 실패 → 다음 캡차 시도
          break;
        }
      }

      if (otpSent) break;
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
      // 현재 URL 기억 — 내비게이션 여부 판단에 사용
      const otpPageUrl = page.url();

      // OTP 입력
      await page.fill("#ctifNo", code.trim());
      await sleep(300);

      // 결과 수집 채널
      // (1) AJAX 응답: resultCd 기반
      // (2) 페이지 내비게이션: 올바른 코드 입력 시 SKT mpost는 AJAX 대신
      //     회원가입 페이지로 바로 이동할 수 있음 → 내비게이션 감지 = 성공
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

      // 페이지 내비게이션 감지 — OTP 페이지에서 벗어나면 성공으로 간주
      const navPromise = page
        .waitForURL((url) => url.href !== otpPageUrl, { timeout: 15_000 })
        .then(() => {
          navigated = true;
        })
        .catch(() => {});

      // factorSmsAuthConfNew 실행
      await page.evaluate(() => {
        const w = window as unknown as Record<string, (...args: string[]) => void>;
        if (typeof w.factorSmsAuthConfNew === "function") {
          w.factorSmsAuthConfNew("frmSmsCertify", "certCheck");
        }
      });

      // AJAX 응답 또는 내비게이션 대기 (최대 15초)
      const deadline = Date.now() + 15_000;
      while (Date.now() < deadline) {
        await sleep(400);

        // 페이지가 OTP 폼에서 다른 URL로 이동 → 인증 성공
        if (navigated || page.url() !== otpPageUrl) {
          logger.info({ newUrl: page.url() }, "SKT mpost: OTP 후 페이지 이동 감지 — 인증 성공");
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
          // 인증번호 불일치 다이얼로그가 뜨는 경우 추가 대기 없이 즉시 실패 반환
          return false;
        }
      }

      await navPromise; // cleanup
      await page.unroute("**/logIn/smsCerfCertify.ajax").catch(() => {});

      // 마지막으로 URL 재확인 (루프 직후 내비게이션 경우)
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
