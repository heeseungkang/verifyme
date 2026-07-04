import { Link, useLocation } from "wouter";
import { Button } from "@/components/ui/button";
import { useAuth } from "@/hooks/use-auth";
import { ShieldCheck, FileText } from "lucide-react";

export function Navbar() {
  const { isAuthenticated, logout } = useAuth();
  const [location] = useLocation();

  return (
    <nav className="sticky top-0 z-50 w-full border-b border-border/40 bg-background/95 backdrop-blur supports-[backdrop-filter]:bg-background/60">
      <div className="container mx-auto flex h-16 max-w-screen-xl items-center justify-between px-4">
        <div className="flex items-center gap-6">
          <Link href="/" className="flex items-center gap-2 font-logo font-semibold tracking-tight text-primary">
            <ShieldCheck className="h-6 w-6" />
            <span>Verifyme</span>
          </Link>
          <span className="hidden sm:inline-flex items-center gap-1 rounded-full border border-amber-300 bg-amber-50 px-2.5 py-0.5 text-[11px] font-medium text-amber-700 dark:border-amber-700 dark:bg-amber-900/20 dark:text-amber-400">
            <FileText className="h-3 w-3" />
            특허출원
          </span>
          <div className="hidden md:flex gap-4 text-sm font-medium text-muted-foreground">
            <Link href="/docs" className={`transition-colors hover:text-foreground ${location === '/docs' ? 'text-foreground' : ''}`}>
              API 문서
            </Link>
            <Link href="/#pricing" className="transition-colors hover:text-foreground">
              요금제
            </Link>
          </div>
        </div>
        <div className="flex items-center gap-4">
          {isAuthenticated ? (
            <>
              <Link href="/dashboard">
                <Button variant="ghost" className="hidden sm:inline-flex" data-testid="link-dashboard">
                  대시보드
                </Button>
              </Link>
              <Button variant="default" onClick={logout} data-testid="button-logout">
                로그아웃
              </Button>
            </>
          ) : (
            <>
              <Link href="/login">
                <Button variant="ghost" className="hidden sm:inline-flex" data-testid="link-login">
                  로그인
                </Button>
              </Link>
              <Link href="/signup">
                <Button variant="default" data-testid="link-signup">
                  회원가입
                </Button>
              </Link>
            </>
          )}
        </div>
      </div>
    </nav>
  );
}
