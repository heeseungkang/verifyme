import type { Page, BrowserContext } from "playwright";

export type CarrierCode = "kt" | "skt" | "lgu" | "kt_mvno" | "skt_mvno" | "lgu_mvno";

/** The 3 base automations — MVNO variants delegate to these */
export type BaseCarrierCode = "kt" | "skt" | "lgu";

export interface CarrierRequestParams {
  phone: string;        // e.g. "01012345678"
  name: string;         // e.g. "홍길동"
  birthdate: string;    // YYMMDD, e.g. "900101"
  carrier: CarrierCode;
  /**
   * 사용할 인증 포털을 명시적으로 지정합니다.
   *   "kt"  → ktAccountsAutomation (accounts.kt.com 통합 포털, 전 통신사 지원)
   *   "skt" → sktMpostAutomation   (mpost.sktelecom.com SKT 전용)
   *   "lgu" → lguMpostAutomation   (mpost.uplus.co.kr LGU+ 전용)
   * 생략하면 carrier 코드 기반으로 자동 선택합니다.
   */
  portal?: "kt" | "skt" | "lgu";
  /**
   * 외국인 여부. skt_mpost 인증에서 사용.
   * true: 외국인 등록번호 기준, false/미설정: 내국인
   */
  isForeigner?: boolean;
  /**
   * 주민번호 뒷 첫 번째 자리 (성별 코드).
   *   1 = 남자 (2000년 이전 출생)
   *   2 = 여자 (2000년 이전 출생)
   *   3 = 남자 (2000년 이후 출생)
   *   4 = 여자 (2000년 이후 출생)
   *
   * 통합 포털 인증 등 주민번호 뒷 1자리를
   * 별도 입력란으로 요구하는 페이지에서 사용됩니다.
   * 기본값: "1" (남자, 2000년 이전)
   */
  genderDigit?: string;
}

/**
 * Optional progress hooks passed into requestOtp so the live screenshot store
 * can attach to the page and surface step labels for the dashboard test panel.
 */
export interface RequestOtpHooks {
  /** Called once the Playwright page is created, before navigation. */
  onPage?: (page: Page) => void;
  /** Called at key milestones with a human-readable (Korean) progress label. */
  setStep?: (step: string) => void;
}

export interface CarrierAutomation {
  carrier: CarrierCode;
  /**
   * Short stable identifier for the portal this automation targets.
   * Used to attribute error messages so operators know which portal actually ran.
   * Examples: "kt_accounts", "kt_fallback", "skt_mpost", "skt_fallback", "lgu_mpost", "lgu_fallback".
   */
  portalId: string;
  /**
   * Navigate to the carrier's verification page, fill in user details,
   * and trigger OTP SMS dispatch. Returns the Playwright page object that
   * must be kept alive until confirmOtp is called.
   */
  requestOtp(params: CarrierRequestParams, hooks?: RequestOtpHooks): Promise<{
    page: Page;
    context: BrowserContext;
  }>;
  /**
   * Submit the OTP received by the user into the already-open page.
   * Returns true if verification succeeded, throws on failure/timeout.
   */
  confirmOtp(page: Page, code: string): Promise<boolean>;
}

export interface LiveCarrierSession {
  page: Page;
  context: BrowserContext;
  carrier: CarrierCode;
  params: CarrierRequestParams;
  /**
   * The automation that actually produced `page` (portal or fallback). OTP
   * confirm MUST use this same automation — `page`'s DOM only matches the
   * automation that created it. Using a carrier-based automation here breaks
   * cross-portal flows (e.g. KT 통합 포털로 SKT 인증 시 confirm을 SKT mpost로
   *시도하면 셀렉터 불일치로 실패).
   */
  automation: CarrierAutomation;
  status: "awaiting_otp" | "verified" | "failed";
  error?: string;
  expiresAt: Date;
}
