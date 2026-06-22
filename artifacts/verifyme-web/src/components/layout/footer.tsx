export function Footer() {
  return (
    <footer className="border-t border-border/40 bg-background">
      <div className="container mx-auto max-w-screen-xl px-4 py-12 md:py-16">
        <div className="grid grid-cols-2 gap-8 md:grid-cols-4">
          <div className="col-span-2">
            <span className="text-lg font-bold tracking-tight text-primary flex items-center gap-2 mb-4">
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
        <div className="mt-12 pt-8 border-t border-border/40 flex flex-col md:flex-row items-center justify-between text-sm text-muted-foreground">
          <p>© {new Date().getFullYear()} Verifyme.kr. All rights reserved.</p>
          <div className="flex space-x-6 mt-4 md:mt-0">
            <a href="#" className="hover:text-foreground transition-colors">개인정보처리방침</a>
            <a href="#" className="hover:text-foreground transition-colors">이용약관</a>
            <a href="#" className="hover:text-foreground transition-colors">보안정책</a>
          </div>
        </div>
      </div>
    </footer>
  );
}
