export type CarrierCode = "kt" | "skt" | "lgu" | "kt_mvno" | "skt_mvno" | "lgu_mvno";
export type CarrierSubTab = "auto" | "kt" | "lgu" | "skt";

/**
 * portal 파라미터(명시) 또는 carrier 코드(자동) 로부터 실제 사용되는 인증 포털을
 * 사람이 읽을 수 있는 이름과 대응하는 전용 탭으로 변환한다.
 */
export function resolvePortal(
  portal: "kt" | "skt" | "lgu" | undefined,
  carrier: CarrierCode,
): { name: string; tab: CarrierSubTab } {
  const p =
    portal ??
    (carrier.startsWith("skt") ? "skt" : carrier.startsWith("lgu") ? "lgu" : "kt");
  switch (p) {
    case "skt":
      return { name: "SKT 공인알림문자", tab: "skt" };
    case "lgu":
      return { name: "LGU+ 공인알림문자", tab: "lgu" };
    default:
      return { name: "KT 통합 포털", tab: "kt" };
  }
}

/**
 * 인증 실패 시 백엔드 에러 코드 + 실제 사용된 포털명을 조합해 구체적인
 * 한국어 실패 메시지와 대체 포털 전환 안내를 만든다.
 */
export function buildCarrierFailure(
  errorCode: string | null | undefined,
  portal: "kt" | "skt" | "lgu" | undefined,
  carrier: CarrierCode,
): { reason: string; guidance?: string } {
  const { name, tab } = resolvePortal(portal, carrier);

  const tabLabels: Record<CarrierSubTab, string> = {
    auto: "통합(자동)",
    kt: "KT",
    skt: "SKT",
    lgu: "LGU+",
  };
  const alternatives = (["kt", "skt", "lgu"] as CarrierSubTab[])
    .filter((t) => t !== tab)
    .map((t) => `${tabLabels[t]} 탭`)
    .join(" 또는 ");
  const switchHint = `다른 포털(${alternatives})로 전환해 다시 시도해보세요.`;

  switch (errorCode) {
    case "CAPTCHA":
      return {
        reason: `${name}에서 reCAPTCHA(자동 입력 방지) 보안 검사에 막혀 인증을 진행할 수 없습니다.`,
        guidance: `잠시 후 다시 시도하면 해제될 수 있습니다. 계속 실패하면 ${switchHint}`,
      };
    case "SESSION_LOST":
      return {
        reason: `${name} 인증 세션이 유실되었습니다(서버 재시작 등). 처음부터 다시 인증을 시작해주세요.`,
      };
    case "AUTOMATION_ERROR":
      return {
        reason: `${name} 인증 자동화 처리 중 오류가 발생했습니다. 잠시 후 다시 시도해주세요.`,
        guidance: switchHint,
      };
    default:
      return {
        reason: `${name}에서 통신사 인증에 실패했습니다. 입력 정보를 확인하고 다시 시도해주세요.`,
        guidance: switchHint,
      };
  }
}
