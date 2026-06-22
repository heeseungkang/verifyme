import { Link, useLocation } from "wouter";
import { Button } from "@/components/ui/button";
import { useAuth } from "@/hooks/use-auth";
import { ShieldCheck } from "lucide-react";

export function Navbar() {
  const { isAuthenticated, logout } = useAuth();
  const [location] = useLocation();

  return (
    <nav className="sticky top-0 z-50 w-full border-b border-border/40 bg-background/95 backdrop-blur supports-[backdrop-filter]:bg-background/60">
      <div className="container mx-auto flex h-16 max-w-screen-xl items-center justify-between px-4">
        <div className="flex items-center gap-6">
          <Link href="/" className="flex items-center gap-2 font-bold tracking-tight text-primary">
            <ShieldCheck className="h-6 w-6" />
            <span>Verifyme</span>
          </Link>
          <div className="hidden md:flex gap-4 text-sm font-medium text-muted-foreground">
            <Link href="/docs" className={`transition-colors hover:text-foreground ${location === '/docs' ? 'text-foreground' : ''}`}>
              API Docs
            </Link>
            <Link href="/#pricing" className="transition-colors hover:text-foreground">
              Pricing
            </Link>
          </div>
        </div>
        <div className="flex items-center gap-4">
          {isAuthenticated ? (
            <>
              <Link href="/dashboard">
                <Button variant="ghost" className="hidden sm:inline-flex" data-testid="link-dashboard">
                  Dashboard
                </Button>
              </Link>
              <Button variant="default" onClick={logout} data-testid="button-logout">
                Logout
              </Button>
            </>
          ) : (
            <>
              <Link href="/login">
                <Button variant="ghost" className="hidden sm:inline-flex" data-testid="link-login">
                  Log in
                </Button>
              </Link>
              <Link href="/signup">
                <Button variant="default" data-testid="link-signup">
                  Sign up
                </Button>
              </Link>
            </>
          )}
        </div>
      </div>
    </nav>
  );
}
