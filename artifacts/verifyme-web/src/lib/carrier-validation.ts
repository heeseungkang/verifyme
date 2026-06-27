export interface CarrierOption {
  value: string;
  label: string;
}

export interface CarrierValidationResult {
  code: string;
  mismatch: string | null;
}

/**
 * 드롭다운 선택 값의 유효성과 표시 텍스트-value 일치 여부를 검증한다.
 *
 * @param raw         - e.target.value (선택된 option의 value 속성)
 * @param selectedText - e.target.selectedOptions[0]?.text (DOM에 실제 표시된 텍스트)
 * @param options     - 해당 패널에서 허용되는 통신사 옵션 배열
 *
 * 검증 실패 시 code를 첫 번째 옵션으로 리셋하고 mismatch에 사용자 메시지를 반환한다.
 * 검증 성공 시 mismatch = null.
 */
export function validateCarrierSelect(
  raw: string,
  selectedText: string,
  options: CarrierOption[],
): CarrierValidationResult {
  const match = options.find((o) => o.value === raw);

  if (!match) {
    return {
      code: options[0].value,
      mismatch: `"${raw}"은(는) 허용되지 않는 통신사 코드입니다. 다시 선택해 주세요.`,
    };
  }

  if (selectedText && selectedText !== match.label) {
    return {
      code: options[0].value,
      mismatch: `통신사 표시값("${selectedText}")과 실제 코드("${match.label}")가 일치하지 않습니다. 다시 선택해 주세요.`,
    };
  }

  return { code: match.value, mismatch: null };
}
