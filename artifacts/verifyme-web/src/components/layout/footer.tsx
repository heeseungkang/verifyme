export function Footer() {
  return (
    <footer className="border-t border-border/40 bg-background">
      <div className="container mx-auto max-w-screen-xl px-4 py-12 md:py-16">
        <div className="grid grid-cols-2 gap-8 md:grid-cols-4">
          <div className="col-span-2">
            <span className="text-lg font-logo font-semibold tracking-tight text-primary flex items-center gap-2 mb-4">
              Verifyme.kr
            </span>
            <p className="text-sm text-muted-foreground max-w-xs leading-relaxed">
              한국 스타트업과 기업을 위한 안전하고 빠른 본인인증 API 플랫폼입니다.
            </p>
          </div>
          <div>
            <h3 className="mb-4 text-sm font-semibold">서비스</h3>
            <ul className="space-y-3 text-sm text-muted-foreground">
              <li><a href="#" className="hover:text-foreground transition-colors">통신사 인증</a></li>
              <li><a href="#" className="hover:text-foreground transition-colors">SMS 인증</a></li>
              <li><a href="#" className="hover:text-foreground transition-colors">요금제</a></li>
              <li><a href="/docs" className="hover:text-foreground transition-colors">API 문서</a></li>
            </ul>
          </div>
          <div>
            <h3 className="mb-4 text-sm font-semibold">회사</h3>
            <ul className="space-y-3 text-sm text-muted-foreground">
              <li><a href="#" className="hover:text-foreground transition-colors">소개</a></li>
              <li><a href="#" className="hover:text-foreground transition-colors">블로그</a></li>
              <li><a href="#" className="hover:text-foreground transition-colors">문의</a></li>
              <li><a href="#" className="hover:text-foreground transition-colors">이용약관</a></li>
            </ul>
          </div>
        </div>
        <div className="mt-10 mb-6 flex items-center justify-center gap-2 text-sm font-medium text-primary">
          <svg className="h-4 w-4 flex-shrink-0" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
            <path strokeLinecap="round" strokeLinejoin="round" d="M9 12h6m-6 4h6m2 5H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z" />
          </svg>
          특허출원 기술로 서비스가 제공됩니다
        </div>
        <div className="pt-8 border-t border-border/40 flex flex-col md:flex-row items-center justify-between text-sm text-muted-foreground">
          <p>© {new Date().getFullYear()} Verifyme.kr. All rights reserved.</p>
          <div className="flex space-x-6 mt-4 md:mt-0">
            <a href="/privacy" className="hover:text-foreground transition-colors">개인정보처리방침</a>
            <a href="#" className="hover:text-foreground transition-colors">이용약관</a>
            <a href="#" className="hover:text-foreground transition-colors">보안정책</a>
          </div>
        </div>
        <div className="pt-6 mt-2 border-t border-border/40 text-xs text-muted-foreground leading-relaxed text-center md:text-left">
          <p>㈜닷네임코리아 사업자등록번호 214-86-57203 · 대표 강희승 · 통신판매업신고 강남-10168호</p>
          <p>서울 강남구 도곡로 112, 2층 · T. 060-300-2254</p>
        </div>
      </div>
    </footer>
  );
}
