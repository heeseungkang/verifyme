import { describe, it, expect } from "vitest";
import { resolvePortal, buildCarrierFailure } from "./carrier-failure";
import type { CarrierCode } from "./carrier-failure";

// ---------------------------------------------------------------------------
// resolvePortal
// ---------------------------------------------------------------------------

describe("resolvePortal — 명시 portal", () => {
  it("portal=kt → KT 통합 포털, tab=kt", () => {
    const r = resolvePortal("kt", "skt");
    expect(r.name).toBe("KT 통합 포털");
    expect(r.tab).toBe("kt");
  });

  it("portal=skt → SKT 공인알림문자, tab=skt", () => {
    const r = resolvePortal("skt", "kt");
    expect(r.name).toBe("SKT 공인알림문자");
    expect(r.tab).toBe("skt");
  });

  it("portal=lgu → LGU+ 공인알림문자, tab=lgu", () => {
    const r = resolvePortal("lgu", "kt");
    expect(r.name).toBe("LGU+ 공인알림문자");
    expect(r.tab).toBe("lgu");
  });
});

describe("resolvePortal — portal 미지정(carrier 자동 선택)", () => {
  const cases: Array<[CarrierCode, string, string]> = [
    ["kt",       "KT 통합 포털",      "kt"],
    ["kt_mvno",  "KT 통합 포털",      "kt"],
    ["skt",      "SKT 공인알림문자",  "skt"],
    ["skt_mvno", "SKT 공인알림문자",  "skt"],
    ["lgu",      "LGU+ 공인알림문자", "lgu"],
    ["lgu_mvno", "LGU+ 공인알림문자", "lgu"],
  ];

  for (const [carrier, expectedName, expectedTab] of cases) {
    it(`carrier=${carrier} → ${expectedName} / tab=${expectedTab}`, () => {
      const r = resolvePortal(undefined, carrier);
      expect(r.name).toBe(expectedName);
      expect(r.tab).toBe(expectedTab);
    });
  }
});

// ---------------------------------------------------------------------------
// buildCarrierFailure — 에러 코드별 메시지
// ---------------------------------------------------------------------------

describe("buildCarrierFailure — CAPTCHA", () => {
  it("KT 포털에서 CAPTCHA 실패: 포털명 + reCAPTCHA 문구 + 전환 안내 포함", () => {
    const r = buildCarrierFailure("CAPTCHA", "kt", "kt");
    expect(r.reason).toContain("KT 통합 포털");
    expect(r.reason).toContain("reCAPTCHA");
    expect(r.guidance).toBeDefined();
    expect(r.guidance).toMatch(/SKT 탭/);
    expect(r.guidance).toMatch(/LGU\+ 탭/);
  });

  it("SKT 포털에서 CAPTCHA 실패: 포털명 + 전환 안내에 KT/LGU+ 포함", () => {
    const r = buildCarrierFailure("CAPTCHA", "skt", "skt");
    expect(r.reason).toContain("SKT 공인알림문자");
    expect(r.guidance).toMatch(/KT 탭/);
    expect(r.guidance).toMatch(/LGU\+ 탭/);
  });

  it("LGU+ 포털에서 CAPTCHA 실패: 포털명 + 전환 안내에 KT/SKT 포함", () => {
    const r = buildCarrierFailure("CAPTCHA", "lgu", "lgu");
    expect(r.reason).toContain("LGU+ 공인알림문자");
    expect(r.guidance).toMatch(/KT 탭/);
    expect(r.guidance).toMatch(/SKT 탭/);
  });
});

describe("buildCarrierFailure — SESSION_LOST", () => {
  it("KT: 세션 유실 메시지, guidance 없음", () => {
    const r = buildCarrierFailure("SESSION_LOST", "kt", "kt");
    expect(r.reason).toContain("KT 통합 포털");
    expect(r.reason).toContain("세션이 유실");
    expect(r.guidance).toBeUndefined();
  });

  it("SKT: 세션 유실 메시지, guidance 없음", () => {
    const r = buildCarrierFailure("SESSION_LOST", "skt", "skt");
    expect(r.reason).toContain("SKT 공인알림문자");
    expect(r.guidance).toBeUndefined();
  });

  it("LGU+: 세션 유실 메시지, guidance 없음", () => {
    const r = buildCarrierFailure("SESSION_LOST", "lgu", "lgu");
    expect(r.reason).toContain("LGU+ 공인알림문자");
    expect(r.guidance).toBeUndefined();
  });
});

describe("buildCarrierFailure — AUTOMATION_ERROR", () => {
  it("KT: 자동화 오류 메시지 + 전환 안내", () => {
    const r = buildCarrierFailure("AUTOMATION_ERROR", "kt", "kt");
    expect(r.reason).toContain("KT 통합 포털");
    expect(r.reason).toContain("자동화 처리 중 오류");
    expect(r.guidance).toBeDefined();
    expect(r.guidance).toMatch(/SKT 탭/);
  });

  it("SKT: 자동화 오류 메시지 + 전환 안내에 KT/LGU+ 포함", () => {
    const r = buildCarrierFailure("AUTOMATION_ERROR", "skt", "skt");
    expect(r.reason).toContain("SKT 공인알림문자");
    expect(r.guidance).toMatch(/KT 탭/);
    expect(r.guidance).toMatch(/LGU\+ 탭/);
  });
});

describe("buildCarrierFailure — 기타/알 수 없는 코드", () => {
  it("null 에러코드: 기본 실패 메시지 + 전환 안내", () => {
    const r = buildCarrierFailure(null, "kt", "kt");
    expect(r.reason).toContain("KT 통합 포털");
    expect(r.reason).toContain("통신사 인증에 실패");
    expect(r.guidance).toBeDefined();
  });

  it("undefined 에러코드: 기본 실패 메시지 + 전환 안내", () => {
    const r = buildCarrierFailure(undefined, "skt", "skt");
    expect(r.reason).toContain("SKT 공인알림문자");
    expect(r.guidance).toBeDefined();
  });

  it("임의 문자열 에러코드: 기본 실패 메시지", () => {
    const r = buildCarrierFailure("UNKNOWN_XYZ", "lgu", "lgu");
    expect(r.reason).toContain("LGU+ 공인알림문자");
    expect(r.reason).toContain("통신사 인증에 실패");
    expect(r.guidance).toBeDefined();
  });
});

// ---------------------------------------------------------------------------
// buildCarrierFailure — carrier 자동 선택(portal 미지정)
// ---------------------------------------------------------------------------

describe("buildCarrierFailure — portal 미지정, carrier로 자동 선택", () => {
  it("carrier=kt, portal=undefined → KT 통합 포털 사용", () => {
    const r = buildCarrierFailure("CAPTCHA", undefined, "kt");
    expect(r.reason).toContain("KT 통합 포털");
  });

  it("carrier=kt_mvno, portal=undefined → KT 통합 포털 사용", () => {
    const r = buildCarrierFailure("AUTOMATION_ERROR", undefined, "kt_mvno");
    expect(r.reason).toContain("KT 통합 포털");
    expect(r.guidance).toMatch(/SKT 탭/);
  });

  it("carrier=skt_mvno, portal=undefined → SKT 공인알림문자 사용", () => {
    const r = buildCarrierFailure("CAPTCHA", undefined, "skt_mvno");
    expect(r.reason).toContain("SKT 공인알림문자");
    expect(r.guidance).toMatch(/KT 탭/);
  });

  it("carrier=lgu_mvno, portal=undefined → LGU+ 공인알림문자 사용", () => {
    const r = buildCarrierFailure("SESSION_LOST", undefined, "lgu_mvno");
    expect(r.reason).toContain("LGU+ 공인알림문자");
    expect(r.guidance).toBeUndefined();
  });
});

// ---------------------------------------------------------------------------
// buildCarrierFailure — 명시 portal이 carrier와 다를 때
// ---------------------------------------------------------------------------

describe("buildCarrierFailure — 명시 portal이 carrier와 다를 때", () => {
  it("carrier=lgu지만 portal=kt를 명시 → KT 통합 포털 기준으로 메시지 생성", () => {
    const r = buildCarrierFailure("CAPTCHA", "kt", "lgu");
    expect(r.reason).toContain("KT 통합 포털");
    expect(r.guidance).toMatch(/LGU\+ 탭/);
  });

  it("carrier=kt지만 portal=skt를 명시 → SKT 공인알림문자 기준으로 메시지 생성", () => {
    const r = buildCarrierFailure("AUTOMATION_ERROR", "skt", "kt");
    expect(r.reason).toContain("SKT 공인알림문자");
    expect(r.guidance).toMatch(/KT 탭/);
  });
});
