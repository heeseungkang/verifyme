/**
 * "네이버로 로그인/회원가입" 버튼 — 클릭 시 백엔드의 OAuth 시작 엔드포인트로 이동한다.
 * 로그인과 회원가입 모두 동일한 흐름(네이버 계정 조회 → 없으면 자동 생성)이므로 버튼 문구만 다르다.
 */
export function NaverLoginButton({ label = "네이버로 계속하기" }: { label?: string }) {
  return (
    <a
      href="/api/v1/auth/naver/start"
      className="flex w-full items-center justify-center gap-2 rounded-md bg-[#03C75A] px-4 py-2.5 text-sm font-semibold text-white transition-colors hover:bg-[#02b350]"
      data-testid="button-naver-login"
    >
      <NaverGlyph />
      {label}
    </a>
  );
}

function NaverGlyph() {
  return (
    <svg width="16" height="16" viewBox="0 0 20 20" fill="none" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">
      <path d="M11.5 10.6L6.6 3.5H3v13h4.5V9.4l4.9 7.1H16v-13h-4.5v7.1z" fill="white" />
    </svg>
  );
}
