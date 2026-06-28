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
  const makeAuto = (carrier: string) => ({
    carrier,
    requestOtp: vi.fn(async () => ({ page: fakePage, context: fakeContext })),
    confirmOtp: vi.fn(async () => true),
  });
  return {
    fakePage,
    fakeContext,
    ktAccounts: makeAuto("kt"),
    kt: makeAuto("kt"),
    skt: makeAuto("skt"),
    lgu: makeAuto("lgu"),
    lguMpost: makeAuto("lgu"),
    sktMpost: makeAuto("skt"),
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
