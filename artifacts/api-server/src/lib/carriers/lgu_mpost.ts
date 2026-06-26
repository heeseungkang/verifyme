/**
 * LG U+ 공인알림문자 포털 본인인증 자동화
 *
 * 대상: https://mpost.uplus.co.kr/auth/loginInit
 *
 * DOM 분석 (2026-06-26):
 *   - #smsName           이름
 *   - #smsBirthday       생년월일 YYMMDD 6자리
 *   - #smsGender         주민번호 뒷 첫 번째 자리 (1/2/3/4)
 *   - #smsPhoneNo        휴대폰번호 (하이픈 없이)
 *   - #chk_top           전체 동의 체크박스
 *   - #confirm           인증요청 버튼 → validPerson() → goSmsCert()
 *   - #certNum           OTP 6자리 입력
 *
 * AJAX 엔드포인트:
 *   POST /auth/loginSetSmsNumAjax   → 인증요청 (SMS 발송)
 *     성공: { status: "success" }
 *     실패: alert(data.msg)
 *   POST /auth/loginChkSmsNumAjax   → OTP 확인
 *     성공: { status: "same" } → certSmsFrm.submit()
 *     실패: alert(data.errorMessage)
 *
 * 실패 메시지:
 *   "LG U+가입자가 아닙니다" → 통신사 불일치
 *   "본인명의 핸드폰으로 시도하세요" → 본인 아님 오류
 *
 * 프록시: SOCKS5_PROXY_URL (한국 거주용 IP)
 */

import type { Page, BrowserContext } from "playwright";
import type { CarrierAutomation, CarrierRequestParams, RequestOtpHooks } from "./types";
import { browserPool } from "../browser-pool";
import { logger } from "../logger";
import { sleep } from "../stealth";

const MPOST_URL = "https://mpost.uplus.co.kr/auth/loginInit";
const NAV_TIMEOUT = 40_000;

export class LguMpostError extends Error {
  constructor(
    message: string,
    public readonly code:
      | "FAILED"
      | "TIMEOUT"
      | "CARRIER_NOT_FOUND"
      | "SELF_PHONE"
      | "PAGE_ERROR",
  ) {
    super(message);
    this.name = "LguMpostError";
  }
}

/** YYMMDD 또는 YYYYMMDD → YYMMDD 6자리 */
function toBirthday6(birthdate: string): string {
  if (birthdate.length === 8) return birthdate.slice(2);
  return birthdate.slice(0, 6);
}

/** 에러 메시지에서 코드 분류 */
function classifyMsg(msg: string): LguMpostError {
  const m = msg.toLowerCase();
  if (m.includes("lgu+가입자") || m.includes("lg u+가입자") || m.includes("가입자가 아닙니다")) {
    return new LguMpostError(`LGU+ 가입자가 아닙니다: ${msg}`, "CARRIER_NOT_FOUND");
  }
  if (m.includes("본인명의") || m.includes("본인 명의")) {
    return new LguMpostError(`본인명의 오류: ${msg}`, "SELF_PHONE");
  }
  return new LguMpostError(msg, "FAILED");
}

export const lguMpostAutomation: CarrierAutomation = {
  carrier: "lgu" as const,

  async requestOtp(
    params: CarrierRequestParams,
    hooks?: RequestOtpHooks,
  ): Promise<{ page: Page; context: BrowserContext }> {
    const phone = params.phone.replace(/-/g, "");
    const name = params.name ?? "";
    const birthday6 = toBirthday6(params.birthdate ?? "");
    const gender = params.genderDigit ?? "1";

    const { page, context } = await browserPool.newPage();
    hooks?.onPage?.(page);
    hooks?.setStep?.("mpost.uplus.co.kr 접속 중");

    // ── 다이얼로그 메시지 캡처 ─────────────────────────────────────────
    let dialogMsg = "";
    page.on("dialog", async (dialog) => {
      const msg = dialog.message();
      logger.info({ msg }, "LGU+ mpost: dialog");
      dialogMsg = msg;
      await dialog.accept();
    });

    // ── 인증요청 AJAX 응답 캡처 ───────────────────────────────────────
    let smsAjaxResult: { status: string; msg?: string } | null = null;
    await page.route("**/auth/loginSetSmsNumAjax", async (route, req) => {
      const res = await route.fetch();
      const body = await res.text();
      try { smsAjaxResult = JSON.parse(body); } catch { smsAjaxResult = { status: "error", msg: body }; }
      logger.info({ smsAjaxResult }, "LGU+ mpost: loginSetSmsNumAjax 응답");
      await route.fulfill({ response: res, body });
    });

    // ── 페이지 로드 ────────────────────────────────────────────────────
    try {
      await page.goto(MPOST_URL, { timeout: NAV_TIMEOUT, waitUntil: "domcontentloaded" });
    } catch (e) {
      await context.close().catch(() => {});
      throw new LguMpostError(`페이지 로드 실패: ${e}`, "PAGE_ERROR");
    }
    await sleep(1200);

    hooks?.setStep?.("약관 동의");

    // 전체 동의 체크박스 클릭
    await page.evaluate(() => {
      const chk = document.getElementById("chk_top") as HTMLInputElement | null;
      if (chk && !chk.checked) chk.click();
    });
    await sleep(400);

    hooks?.setStep?.("정보 입력 중");

    // 이름
    await page.fill("#smsName", name);
    await sleep(150 + Math.random() * 100);

    // 생년월일
    await page.fill("#smsBirthday", birthday6);
    await sleep(150 + Math.random() * 100);

    // 성별
    await page.fill("#smsGender", gender);
    await sleep(150 + Math.random() * 100);

    // 휴대폰번호
    await page.fill("#smsPhoneNo", phone);
    await sleep(400 + Math.random() * 200);

    hooks?.setStep?.("인증요청 중");

    // 인증요청 버튼 클릭 — onclick="javascript:validPerson(); return false;"
    await page.click("#confirm");

    // AJAX 응답 대기 (최대 20초)
    const deadline = Date.now() + 20_000;
    while (Date.now() < deadline) {
      await sleep(400);

      // 에러 다이얼로그가 먼저 뜬 경우
      if (dialogMsg) {
        const err = classifyMsg(dialogMsg);
        logger.warn({ dialogMsg, code: err.code }, "LGU+ mpost: 인증요청 실패 (dialog)");
        await context.close().catch(() => {});
        throw err;
      }

      // AJAX 응답 수신
      if (smsAjaxResult !== null) {
        const r = smsAjaxResult;
        smsAjaxResult = null;

        if (r.status === "success") {
          logger.info("LGU+ mpost: SMS 발송 성공 — OTP 입력 대기");
          hooks?.setStep?.("OTP 대기 중");

          // #certNum 활성화 대기 (최대 5초)
          await page.waitForFunction(
            () => {
              const el = document.getElementById("certNum") as HTMLInputElement | null;
              return el && !el.disabled;
            },
            { timeout: 5_000 },
          ).catch(() => {
            logger.warn("LGU+ mpost: #certNum 활성화 타임아웃 — 계속 진행");
          });

          return { page, context };
        }

        // AJAX 자체 에러
        const errMsg = r.msg ?? JSON.stringify(r);
        logger.warn({ errMsg }, "LGU+ mpost: loginSetSmsNumAjax 실패");
        await context.close().catch(() => {});
        throw classifyMsg(errMsg);
      }
    }

    // 타임아웃 — 마지막으로 다이얼로그 체크
    if (dialogMsg) {
      const err = classifyMsg(dialogMsg);
      await context.close().catch(() => {});
      throw err;
    }

    await context.close().catch(() => {});
    throw new LguMpostError("인증요청 타임아웃: AJAX 응답 없음", "TIMEOUT");
  },

  async confirmOtp(page: Page, code: string): Promise<boolean> {
    try {
      // OTP 입력
      await page.fill("#certNum", code.trim());
      await sleep(300);

      // OTP 확인 AJAX 응답 캡처
      let otpResult: { status: string; errorMessage?: string } | null = null;
      await page.route("**/auth/loginChkSmsNumAjax", async (route, req) => {
        const res = await route.fetch();
        const body = await res.text();
        try { otpResult = JSON.parse(body); } catch { otpResult = { status: "error", errorMessage: body }; }
        logger.info({ otpResult }, "LGU+ mpost: loginChkSmsNumAjax 응답");
        await route.fulfill({ response: res, body });
      });

      // 다이얼로그 캡처 (OTP 불일치 alert)
      let otpDialog = "";
      page.on("dialog", async (d) => {
        otpDialog = d.message();
        logger.info({ msg: otpDialog }, "LGU+ mpost: OTP 확인 dialog");
        await d.accept();
      });

      // goSmsResult() 실행
      await page.evaluate(() => {
        if (typeof (window as unknown as Record<string, unknown>).goSmsResult === "function") {
          (window as unknown as Record<string, () => void>).goSmsResult();
        }
      });

      // AJAX 응답 대기 (최대 15초)
      const deadline = Date.now() + 15_000;
      while (Date.now() < deadline) {
        await sleep(400);

        // 다이얼로그 에러
        if (otpDialog) {
          logger.warn({ otpDialog }, "LGU+ mpost: OTP 불일치 또는 에러");
          return false;
        }

        // AJAX 응답
        if (otpResult !== null) {
          const r = otpResult;
          otpResult = null;

          if (r.status === "same") {
            // form submit 후 URL 변경 대기
            hooks?.setStep?.("본인인증 완료 처리 중");
            const urlBefore = page.url();
            try {
              await page.waitForURL((u) => !u.toString().includes("loginInit"), { timeout: 8_000 });
              logger.info({ url: page.url() }, "LGU+ mpost: 인증 완료 (URL 변경)");
              return true;
            } catch {
              // URL 변경 없어도 status=same이면 성공으로 판단
              logger.info({ urlBefore, urlAfter: page.url() }, "LGU+ mpost: status=same, URL 미변경 — 성공 처리");
              return true;
            }
          }

          logger.warn({ r }, "LGU+ mpost: OTP 확인 실패 (status != same)");
          return false;
        }
      }

      logger.warn("LGU+ mpost: OTP 확인 타임아웃");
      return false;
    } catch (e) {
      logger.warn({ err: String(e) }, "LGU+ mpost: confirmOtp 에러");
      return false;
    }
  },
};

