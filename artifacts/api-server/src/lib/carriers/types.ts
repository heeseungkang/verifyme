import type { Page, BrowserContext } from "playwright";

export type CarrierCode = "kt" | "skt" | "lgu" | "kt_mvno" | "skt_mvno" | "lgu_mvno";

/** The 3 base automations — MVNO variants delegate to these */
export type BaseCarrierCode = "kt" | "skt" | "lgu";

export interface CarrierRequestParams {
  phone: string;      // e.g. "01012345678"
  name: string;       // e.g. "홍길동"
  birthdate: string;  // YYMMDD, e.g. "900101"
  carrier: CarrierCode;
}

export interface CarrierAutomation {
  carrier: CarrierCode;
  /**
   * Navigate to the carrier's verification page, fill in user details,
   * and trigger OTP SMS dispatch. Returns the Playwright page object that
   * must be kept alive until confirmOtp is called.
   */
  requestOtp(params: CarrierRequestParams): Promise<{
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
  status: "awaiting_otp" | "verified" | "failed";
  error?: string;
  expiresAt: Date;
}
