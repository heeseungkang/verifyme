import { describe, it, expect } from "vitest";
import { validateCarrierSelect } from "./carrier-validation";

const KT_OPTIONS = [
  { value: "kt", label: "KT" },
  { value: "kt_mvno", label: "KT 알뜰폰" },
];

const ALL_OPTIONS = [
  { value: "kt", label: "KT" },
  { value: "skt", label: "SKT" },
  { value: "lgu", label: "LGU+" },
  { value: "kt_mvno", label: "KT 알뜰폰" },
  { value: "skt_mvno", label: "SKT 알뜰폰" },
  { value: "lgu_mvno", label: "LGU+ 알뜰폰" },
];

describe("validateCarrierSelect", () => {
  describe("정상 케이스 — value와 label이 일치할 때", () => {
    it("KT 정상 선택", () => {
      const result = validateCarrierSelect("kt", "KT", KT_OPTIONS);
      expect(result.code).toBe("kt");
      expect(result.mismatch).toBeNull();
    });

    it("KT 알뜰폰 정상 선택", () => {
      const result = validateCarrierSelect("kt_mvno", "KT 알뜰폰", KT_OPTIONS);
      expect(result.code).toBe("kt_mvno");
      expect(result.mismatch).toBeNull();
    });

    it("SKT 정상 선택 (전체 옵션)", () => {
      const result = validateCarrierSelect("skt", "SKT", ALL_OPTIONS);
      expect(result.code).toBe("skt");
      expect(result.mismatch).toBeNull();
    });

    it("LGU+ 정상 선택 (전체 옵션)", () => {
      const result = validateCarrierSelect("lgu", "LGU+", ALL_OPTIONS);
      expect(result.code).toBe("lgu");
      expect(result.mismatch).toBeNull();
    });

    it("selectedText가 빈 문자열이면 label 검증을 건너뜀", () => {
      const result = validateCarrierSelect("kt", "", KT_OPTIONS);
      expect(result.code).toBe("kt");
      expect(result.mismatch).toBeNull();
    });
  });

  describe("value가 허용 목록에 없는 경우", () => {
    it("알 수 없는 value → 첫 번째 옵션으로 리셋 + mismatch 메시지 반환", () => {
      const result = validateCarrierSelect("unknown", "Unknown", KT_OPTIONS);
      expect(result.code).toBe("kt");
      expect(result.mismatch).not.toBeNull();
      expect(result.mismatch).toContain("허용되지 않는");
    });

    it("KT 패널에 skt value 주입 → 리셋", () => {
      const result = validateCarrierSelect("skt", "SKT", KT_OPTIONS);
      expect(result.code).toBe("kt");
      expect(result.mismatch).not.toBeNull();
    });

    it("빈 문자열 value → 리셋", () => {
      const result = validateCarrierSelect("", "", KT_OPTIONS);
      expect(result.code).toBe("kt");
      expect(result.mismatch).not.toBeNull();
    });
  });

  describe("label-value 불일치 — DOM 텍스트 조작 감지", () => {
    it("value=skt이지만 label=KT로 표시된 경우 → 리셋", () => {
      const result = validateCarrierSelect("skt", "KT", ALL_OPTIONS);
      expect(result.code).toBe("kt");
      expect(result.mismatch).not.toBeNull();
      expect(result.mismatch).toContain("일치하지 않습니다");
    });

    it("value=kt이지만 label=SKT로 표시된 경우 → 리셋", () => {
      const result = validateCarrierSelect("kt", "SKT", KT_OPTIONS);
      expect(result.code).toBe("kt");
      expect(result.mismatch).not.toBeNull();
    });

    it("value=lgu이지만 label=LG유플러스(비표준)로 표시된 경우 → 리셋", () => {
      const result = validateCarrierSelect("lgu", "LG유플러스", ALL_OPTIONS);
      expect(result.code).toBe("kt");
      expect(result.mismatch).not.toBeNull();
    });
  });
});
