import { describe, it, expect, vi, beforeEach } from "vitest";
import type { CarrierCode, CarrierRequestParams } from "./types";

/**
 * 통합(자동) 탭 라우팅 검증.
 *
 * 통합 탭은 portal 파라미터 없이 carrier 코드만 보냅니다. startCarrierVerification은
 * PRIMARY_AUTOMATIONS 매핑으로 올바른 포털 automation을 골라 requestOtp를 호출해야
 * 합니다. 실제 Playwright를 띄우지 않도록 6개 automation 모듈과 carrier-shots를
 * 모두 모킹하고, 어떤 automation의 requestOtp가 호출됐는지로 라우팅을 검증합니다.
 */

const mocks = vi.hoisted(() => {
  const fakePage = {} as unknown;
  const fakeContext = { close: () => Promise.resolve() } as unknown;
  const makeAuto = (carrier: string, portalId: string) => ({
    carrier,
    portalId,
    requestOtp: vi.fn(async () => ({ page: fakePage, context: fakeContext })),
    confirmOtp: vi.fn(async () => true),
  });
  return {
    fakePage,
    fakeContext,
    ktAccounts: makeAuto("kt",  "kt_accounts"),
    kt:         makeAuto("kt",  "kt_fallback"),
    skt:        makeAuto("skt", "skt_fallback"),
    lgu:        makeAuto("lgu", "lgu_fallback"),
    lguMpost:   makeAuto("lgu", "lgu_mpost"),
    sktMpost:   makeAuto("skt", "skt_mpost"),
  };
});

vi.mock("./kt_accounts", () => ({ ktAccountsAutomation: mocks.ktAccounts }));
vi.mock("./kt", () => ({ ktAutomation: mocks.kt }));
vi.mock("./skt", () => ({ sktAutomation: mocks.skt }));
vi.mock("./lgu", () => ({ lguAutomation: mocks.lgu }));
vi.mock("./lgu_mpost", () => ({ lguMpostAutomation: mocks.lguMpost }));
vi.mock("./skt_mpost", () => ({ sktMpostAutomation: mocks.sktMpost }));
vi.mock("../carrier-shots", () => ({
  startCapture: vi.fn(),
  setStep: vi.fn(),
  stopCapture: vi.fn(),
}));

import { startCarrierVerification, getLiveSession, removeLiveSession } from "./index";

const ALL_AUTOS = [
  mocks.ktAccounts,
  mocks.kt,
  mocks.skt,
  mocks.lgu,
  mocks.lguMpost,
  mocks.sktMpost,
] as const;

function params(
  carrier: CarrierCode,
  portal?: "kt" | "skt" | "lgu",
): CarrierRequestParams {
  return {
    phone: "01012345678",
    name: "홍길동",
    birthdate: "900101",
    carrier,
    ...(portal ? { portal } : {}),
  };
}

let sessionCounter = 0;
async function run(carrier: CarrierCode, portal?: "kt" | "skt" | "lgu") {
  const sessionId = `test-session-${sessionCounter++}`;
  const onOtp = vi.fn(async () => {});
  const session = await startCarrierVerification(sessionId, params(carrier, portal), onOtp);
  return { sessionId, session, onOtp };
}

/** Assert exactly one automation's requestOtp was called, and it was `expected`. */
function expectOnlyCalled(expected: { requestOtp: ReturnType<typeof vi.fn> }) {
  for (const auto of ALL_AUTOS) {
    if (auto === expected) {
      expect(auto.requestOtp).toHaveBeenCalledTimes(1);
    } else {
      expect(auto.requestOtp).not.toHaveBeenCalled();
    }
  }
}

beforeEach(() => {
  for (const auto of ALL_AUTOS) {
    auto.requestOtp.mockClear();
    auto.requestOtp.mockImplementation(async () => ({
      page: mocks.fakePage,
      context: mocks.fakeContext,
    }));
    auto.confirmOtp.mockClear();
  }
});

describe("startCarrierVerification — 통합(자동) 탭 라우팅 (portal 미지정)", () => {
  it("kt → ktAccountsAutomation (KT 통합 포털)", async () => {
    await run("kt");
    expectOnlyCalled(mocks.ktAccounts);
  });

  it("skt → sktMpostAutomation (SKT 공인알림문자 포털)", async () => {
    await run("skt");
    expectOnlyCalled(mocks.sktMpost);
  });

  it("lgu → lguMpostAutomation (LGU+ 공인알림문자 포털)", async () => {
    await run("lgu");
    expectOnlyCalled(mocks.lguMpost);
  });

  it("kt_mvno → ktAccountsAutomation (KT 모통신사 포털로 라우팅)", async () => {
    await run("kt_mvno");
    expectOnlyCalled(mocks.ktAccounts);
  });

  it("skt_mvno → sktMpostAutomation (SKT 모통신사 포털로 라우팅)", async () => {
    await run("skt_mvno");
    expectOnlyCalled(mocks.sktMpost);
  });

  it("lgu_mvno → lguMpostAutomation (LGU+ 모통신사 포털로 라우팅)", async () => {
    await run("lgu_mvno");
    expectOnlyCalled(mocks.lguMpost);
  });
});

describe("startCarrierVerification — MVNO는 모통신사와 동일한 포털을 사용한다", () => {
  const pairs: Array<[CarrierCode, CarrierCode]> = [
    ["kt", "kt_mvno"],
    ["skt", "skt_mvno"],
    ["lgu", "lgu_mvno"],
  ];

  for (const [base, mvno] of pairs) {
    it(`${base} 와 ${mvno} 는 같은 automation을 선택한다`, async () => {
      const baseRes = await run(base);
      const mvnoRes = await run(mvno);
      expect(mvnoRes.session.automation).toBe(baseRes.session.automation);
    });
  }
});

describe("startCarrierVerification — 선택된 automation을 세션에 저장한다", () => {
  it("세션의 automation이 호출된 primary automation과 일치한다", async () => {
    const { sessionId, session } = await run("skt");
    expect(session.automation).toBe(mocks.sktMpost);
    const live = getLiveSession(sessionId);
    expect(live?.automation).toBe(mocks.sktMpost);
    expect(live?.carrier).toBe("skt");
    removeLiveSession(sessionId);
  });

  it("OTP 디스패치 후 onOtpDispatched 콜백이 호출된다", async () => {
    const { onOtp } = await run("kt");
    expect(onOtp).toHaveBeenCalledTimes(1);
  });
});

describe("startCarrierVerification — portal 명시 지정 시 해당 포털 강제", () => {
  it("portal=kt 는 carrier와 무관하게 ktAccountsAutomation 사용", async () => {
    await run("skt", "kt");
    expectOnlyCalled(mocks.ktAccounts);
  });

  it("portal=skt 는 carrier와 무관하게 sktMpostAutomation 사용", async () => {
    await run("kt", "skt");
    expectOnlyCalled(mocks.sktMpost);
  });

  it("portal=lgu 는 carrier와 무관하게 lguMpostAutomation 사용", async () => {
    await run("kt", "lgu");
    expectOnlyCalled(mocks.lguMpost);
  });
});

// ---------------------------------------------------------------------------
// Fallback path: primary 실패 → carrier fallback 사용
// ---------------------------------------------------------------------------

describe("startCarrierVerification — primary 실패 시 fallback 경로 검증", () => {
  it("kt primary(ktAccounts) 실패 → kt fallback(ktAutomation) 사용, session.automation = fallback", async () => {
    mocks.ktAccounts.requestOtp.mockRejectedValueOnce(new Error("primary failed"));
    const { session } = await run("kt");
    expect(mocks.ktAccounts.requestOtp).toHaveBeenCalledTimes(1);
    expect(mocks.kt.requestOtp).toHaveBeenCalledTimes(1);
    expect(session.automation).toBe(mocks.kt);
  });

  it("skt primary(sktMpost) 실패 → skt fallback(sktAutomation) 사용, session.automation = fallback", async () => {
    mocks.sktMpost.requestOtp.mockRejectedValueOnce(new Error("primary failed"));
    const { session } = await run("skt");
    expect(mocks.sktMpost.requestOtp).toHaveBeenCalledTimes(1);
    expect(mocks.skt.requestOtp).toHaveBeenCalledTimes(1);
    expect(session.automation).toBe(mocks.skt);
  });

  it("lgu primary(lguMpost) 실패(비-CAPTCHA) → lgu fallback(lguAutomation) 사용, session.automation = fallback", async () => {
    mocks.lguMpost.requestOtp.mockRejectedValueOnce(new Error("primary failed"));
    const { session } = await run("lgu");
    expect(mocks.lguMpost.requestOtp).toHaveBeenCalledTimes(1);
    expect(mocks.lgu.requestOtp).toHaveBeenCalledTimes(1);
    expect(session.automation).toBe(mocks.lgu);
  });

  it("kt_mvno primary 실패 → kt fallback 사용, session.automation = fallback", async () => {
    mocks.ktAccounts.requestOtp.mockRejectedValueOnce(new Error("primary failed"));
    const { session } = await run("kt_mvno");
    expect(mocks.kt.requestOtp).toHaveBeenCalledTimes(1);
    expect(session.automation).toBe(mocks.kt);
  });

  it("skt_mvno primary 실패 → skt fallback 사용, session.automation = fallback", async () => {
    mocks.sktMpost.requestOtp.mockRejectedValueOnce(new Error("primary failed"));
    const { session } = await run("skt_mvno");
    expect(mocks.skt.requestOtp).toHaveBeenCalledTimes(1);
    expect(session.automation).toBe(mocks.skt);
  });

  it("lgu_mvno primary 실패(비-CAPTCHA) → lgu fallback 사용, session.automation = fallback", async () => {
    mocks.lguMpost.requestOtp.mockRejectedValueOnce(new Error("primary failed"));
    const { session } = await run("lgu_mvno");
    expect(mocks.lgu.requestOtp).toHaveBeenCalledTimes(1);
    expect(session.automation).toBe(mocks.lgu);
  });

  it("primary + fallback 모두 실패하면 reject", async () => {
    mocks.ktAccounts.requestOtp.mockRejectedValueOnce(new Error("primary failed"));
    mocks.kt.requestOtp.mockRejectedValueOnce(new Error("fallback failed"));
    await expect(run("kt")).rejects.toThrow("fallback failed");
  });
});

// ---------------------------------------------------------------------------
// Portal attribution: thrown errors carry attemptedPortal identifying the
// last portal that ran, so operators know which portal actually failed.
// ---------------------------------------------------------------------------

describe("startCarrierVerification — 실패한 오류에 attemptedPortal 포털 식별자 포함", () => {
  function makeCaptchaError(msg = "reCAPTCHA blocked") {
    return Object.assign(new Error(msg), { code: "CAPTCHA" });
  }

  it("lgu anti-bot 실패: 오류에 attemptedPortal=lgu_mpost 포함 (primary 포털 식별)", async () => {
    mocks.lguMpost.requestOtp.mockRejectedValueOnce(makeCaptchaError());
    const err = await run("lgu").catch((e: unknown) => e);
    expect((err as { attemptedPortal?: string }).attemptedPortal).toBe("lgu_mpost");
  });

  it("lgu_mvno anti-bot 실패: 오류에 attemptedPortal=lgu_mpost 포함", async () => {
    mocks.lguMpost.requestOtp.mockRejectedValueOnce(makeCaptchaError());
    const err = await run("lgu_mvno").catch((e: unknown) => e);
    expect((err as { attemptedPortal?: string }).attemptedPortal).toBe("lgu_mpost");
  });

  it("kt primary + fallback 모두 실패: 오류에 attemptedPortal=kt_fallback 포함 (마지막 시도 포털)", async () => {
    mocks.ktAccounts.requestOtp.mockRejectedValueOnce(new Error("primary failed"));
    mocks.kt.requestOtp.mockRejectedValueOnce(new Error("fallback failed"));
    const err = await run("kt").catch((e: unknown) => e);
    expect((err as { attemptedPortal?: string }).attemptedPortal).toBe("kt_fallback");
  });

  it("skt primary + fallback 모두 실패: 오류에 attemptedPortal=skt_fallback 포함", async () => {
    mocks.sktMpost.requestOtp.mockRejectedValueOnce(new Error("primary failed"));
    mocks.skt.requestOtp.mockRejectedValueOnce(new Error("fallback failed"));
    const err = await run("skt").catch((e: unknown) => e);
    expect((err as { attemptedPortal?: string }).attemptedPortal).toBe("skt_fallback");
  });

  it("lgu primary(비-CAPTCHA) + fallback 모두 실패: 오류에 attemptedPortal=lgu_fallback 포함", async () => {
    mocks.lguMpost.requestOtp.mockRejectedValueOnce(new Error("primary failed"));
    mocks.lgu.requestOtp.mockRejectedValueOnce(new Error("fallback failed"));
    const err = await run("lgu").catch((e: unknown) => e);
    expect((err as { attemptedPortal?: string }).attemptedPortal).toBe("lgu_fallback");
  });

  it("CAPTCHA code는 fallback 실패 오류에서도 보존된다", async () => {
    mocks.ktAccounts.requestOtp.mockRejectedValueOnce(new Error("primary failed"));
    const fallbackErr = Object.assign(new Error("captcha in fallback"), { code: "CAPTCHA" });
    mocks.kt.requestOtp.mockRejectedValueOnce(fallbackErr);
    const err = await run("kt").catch((e: unknown) => e);
    expect((err as { code?: string }).code).toBe("CAPTCHA");
    expect((err as { attemptedPortal?: string }).attemptedPortal).toBe("kt_fallback");
  });
});

// ---------------------------------------------------------------------------
// Portal-override failure chains: portal=skt or portal=lgu specified.
// Primary (portal automation) fails → intermediate carrier primary → carrier fallback.
// ---------------------------------------------------------------------------

describe("startCarrierVerification — portal 지정 시 실패 체인 검증", () => {
  it("portal=skt, carrier=kt: portal automation(sktMpost) 실패 → carrier primary(ktAccounts) 성공, session.automation = ktAccounts", async () => {
    mocks.sktMpost.requestOtp.mockRejectedValueOnce(new Error("skt portal failed"));
    const { session } = await run("kt", "skt");
    expect(mocks.sktMpost.requestOtp).toHaveBeenCalledTimes(1);
    expect(mocks.ktAccounts.requestOtp).toHaveBeenCalledTimes(1);
    expect(session.automation).toBe(mocks.ktAccounts);
  });

  it("portal=lgu, carrier=kt: portal automation(lguMpost) 실패 → carrier primary(ktAccounts) 성공, session.automation = ktAccounts", async () => {
    mocks.lguMpost.requestOtp.mockRejectedValueOnce(new Error("lgu portal failed"));
    const { session } = await run("kt", "lgu");
    expect(mocks.lguMpost.requestOtp).toHaveBeenCalledTimes(1);
    expect(mocks.ktAccounts.requestOtp).toHaveBeenCalledTimes(1);
    expect(session.automation).toBe(mocks.ktAccounts);
  });

  it("portal=skt, carrier=kt: portal(sktMpost) 실패 → carrier primary(ktAccounts) 실패 → fallback(ktAutomation) 성공, session.automation = kt fallback", async () => {
    mocks.sktMpost.requestOtp.mockRejectedValueOnce(new Error("skt portal failed"));
    mocks.ktAccounts.requestOtp.mockRejectedValueOnce(new Error("carrier primary failed"));
    const { session } = await run("kt", "skt");
    expect(mocks.sktMpost.requestOtp).toHaveBeenCalledTimes(1);
    expect(mocks.ktAccounts.requestOtp).toHaveBeenCalledTimes(1);
    expect(mocks.kt.requestOtp).toHaveBeenCalledTimes(1);
    expect(session.automation).toBe(mocks.kt);
  });

  it("portal=skt, carrier=kt: 3단계 전체 실패 → 오류에 attemptedPortal=kt_fallback 포함", async () => {
    mocks.sktMpost.requestOtp.mockRejectedValueOnce(new Error("skt portal failed"));
    mocks.ktAccounts.requestOtp.mockRejectedValueOnce(new Error("carrier primary failed"));
    mocks.kt.requestOtp.mockRejectedValueOnce(new Error("fallback failed"));
    const err = await run("kt", "skt").catch((e: unknown) => e);
    expect((err as { attemptedPortal?: string }).attemptedPortal).toBe("kt_fallback");
  });

  it("portal=kt, carrier=skt: portal(ktAccounts) 실패 → 중간 단계 없이 바로 carrier fallback(sktAutomation) 시도", async () => {
    // portal=kt → intermediate step is skipped (portal !== "kt" is false)
    mocks.ktAccounts.requestOtp.mockRejectedValueOnce(new Error("kt portal failed"));
    const { session } = await run("skt", "kt");
    expect(mocks.ktAccounts.requestOtp).toHaveBeenCalledTimes(1);
    expect(mocks.skt.requestOtp).toHaveBeenCalledTimes(1);
    expect(session.automation).toBe(mocks.skt);
  });
});

// ---------------------------------------------------------------------------
// Anti-bot short-circuit: LGU+ CAPTCHA → fallback 시도 없이 즉시 throw
// ---------------------------------------------------------------------------

describe("startCarrierVerification — LGU+ anti-bot(CAPTCHA) short-circuit", () => {
  function makeCaptchaError(msg = "reCAPTCHA blocked") {
    const e = Object.assign(new Error(msg), { code: "CAPTCHA" });
    return e;
  }

  it("lgu primary CAPTCHA 오류 → fallback(lguAutomation) 시도 없이 즉시 throw", async () => {
    mocks.lguMpost.requestOtp.mockRejectedValueOnce(makeCaptchaError());
    await expect(run("lgu")).rejects.toThrow("reCAPTCHA blocked");
    expect(mocks.lgu.requestOtp).not.toHaveBeenCalled();
  });

  it("lgu_mvno primary CAPTCHA 오류 → fallback 시도 없이 즉시 throw", async () => {
    mocks.lguMpost.requestOtp.mockRejectedValueOnce(makeCaptchaError());
    await expect(run("lgu_mvno")).rejects.toThrow("reCAPTCHA blocked");
    expect(mocks.lgu.requestOtp).not.toHaveBeenCalled();
  });

  it("throw된 오류는 원래 CAPTCHA code를 보존한다", async () => {
    mocks.lguMpost.requestOtp.mockRejectedValueOnce(makeCaptchaError("anti-bot"));
    const err = await run("lgu").catch((e: unknown) => e);
    expect((err as { code?: string })?.code).toBe("CAPTCHA");
  });

  it("kt CAPTCHA 오류는 short-circuit 안 함 — fallback 시도", async () => {
    mocks.ktAccounts.requestOtp.mockRejectedValueOnce(
      Object.assign(new Error("captcha"), { code: "CAPTCHA" }),
    );
    const { session } = await run("kt");
    expect(mocks.kt.requestOtp).toHaveBeenCalledTimes(1);
    expect(session.automation).toBe(mocks.kt);
  });

  it("skt CAPTCHA 오류는 short-circuit 안 함 — fallback 시도", async () => {
    mocks.sktMpost.requestOtp.mockRejectedValueOnce(
      Object.assign(new Error("captcha"), { code: "CAPTCHA" }),
    );
    const { session } = await run("skt");
    expect(mocks.skt.requestOtp).toHaveBeenCalledTimes(1);
    expect(session.automation).toBe(mocks.skt);
  });
});
