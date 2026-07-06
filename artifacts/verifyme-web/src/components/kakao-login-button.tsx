import { QrCode } from "lucide-react";

/**
 * "카카오로 로그인/회원가입" 버튼 — 클릭 시 백엔드의 OAuth 시작 엔드포인트로 이동한다.
 * 로그인과 회원가입 모두 동일한 흐름(카카오 계정 조회 → 없으면 자동 생성)이므로 버튼 문구만 다르다.
 * 색상/아이콘은 카카오 로그인 버튼 디자인 가이드(#FEE500 배경, 검정 텍스트/아이콘)를 따른다.
 *
 * 카카오는 QR코드 로그인을 기본값으로 강제하는 공식 파라미터를 제공하지 않는다(아이디/비밀번호
 * 폼이 기본 화면). 대신 버튼 아래에 QR코드 로그인 방법을 안내하는 문구를 함께 노출한다.
 */
export function KakaoLoginButton({ label = "카카오로 계속하기" }: { label?: string }) {
  return (
    <div className="space-y-2">
      <a
        href="/api/v1/auth/kakao/start"
        className="flex w-full items-center justify-center gap-2 rounded-md bg-[#FEE500] px-4 py-2.5 text-sm font-semibold text-[#191919] transition-colors hover:bg-[#FDD800]"
        data-testid="button-kakao-login"
      >
        <KakaoGlyph />
        {label}
      </a>
      <div className="flex items-start gap-1.5 rounded-md bg-muted/60 px-2.5 py-2 text-xs leading-relaxed text-muted-foreground">
        <QrCode className="mt-0.5 h-3.5 w-3.5 flex-shrink-0" />
        <span>
          카카오 로그인 화면에서 <b className="font-semibold text-foreground">"QR코드로 로그인"</b>을 선택하면,
          휴대폰 카카오톡 앱의 <b className="font-semibold text-foreground">더보기(•••) → QR코드 스캔</b> 버튼으로
          비밀번호 입력 없이 로그인할 수 있습니다.
        </span>
      </div>
    </div>
  );
}

function KakaoGlyph() {
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">
      <path
        d="M12 3C6.477 3 2 6.463 2 10.714c0 2.735 1.848 5.14 4.62 6.51-.204.752-.738 2.722-.845 3.145-.132.526.192.52.406.379.168-.112 2.67-1.814 3.752-2.552.673.099 1.363.15 2.067.15 5.523 0 10-3.463 10-7.632C22 6.463 17.523 3 12 3z"
        fill="#191919"
      />
    </svg>
  );
}
