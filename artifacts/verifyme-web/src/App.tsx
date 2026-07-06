import { Switch, Route, Router as WouterRouter, useLocation } from "wouter";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { Toaster } from "@/components/ui/toaster";
import { TooltipProvider } from "@/components/ui/tooltip";
import { useEffect } from "react";
import NotFound from "@/pages/not-found";

import Landing from "@/pages/landing";
import Docs from "@/pages/docs";
import Login from "@/pages/login";
import Signup from "@/pages/signup";
import Dashboard from "@/pages/dashboard";
import Admin from "@/pages/admin";
import ForgotPassword from "@/pages/forgot-password";
import ResetPassword from "@/pages/reset-password";
import Privacy from "@/pages/privacy";
import VerifyDanal from "@/pages/verify-danal";

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      retry: false,
      refetchOnWindowFocus: false,
    },
  },
});

/**
 * 어드민 패널에서 위장로그인 시 ?impersonate_token=<jwt> 쿼리 파라미터가
 * 포함된 URL로 이동합니다. 이 컴포넌트가 해당 토큰을 감지하여:
 * 1. localStorage에 verifyme_token 으로 저장
 * 2. URL 파라미터 제거 후 /dashboard 로 이동
 */
function ImpersonationHandler() {
  const [, navigate] = useLocation();

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const impersonateToken = params.get("impersonate_token");
    if (impersonateToken) {
      localStorage.setItem("verifyme_token", impersonateToken);
      // Clean URL and redirect to dashboard
      window.history.replaceState({}, "", window.location.pathname);
      navigate("/dashboard");
    }
  }, [navigate]);

  return null;
}

/**
 * /v1/auth/naver/callback 이 로그인/가입 성공 시 ?naver_token=<jwt>로
 * /login으로 리디렉션한다. (실패 시엔 naver_token 없이 ?naver_error=...만 붙는데,
 * 이는 login.tsx가 직접 처리한다.) 이 컴포넌트는 성공 케이스만 감지하여:
 * 1. localStorage에 verifyme_token 으로 저장
 * 2. URL 파라미터 제거 후 /dashboard 로 이동
 */
function NaverLoginHandler() {
  const [, navigate] = useLocation();

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const naverToken = params.get("naver_token");
    if (naverToken) {
      localStorage.setItem("verifyme_token", naverToken);
      window.history.replaceState({}, "", window.location.pathname);
      navigate("/dashboard");
    }
  }, [navigate]);

  return null;
}

/**
 * /v1/auth/kakao/callback 이 로그인/가입 성공 시 ?kakao_token=<jwt>로
 * /login으로 리디렉션한다. (실패 시엔 kakao_token 없이 ?kakao_error=...만 붙는데,
 * 이는 login.tsx가 직접 처리한다.) 이 컴포넌트는 성공 케이스만 감지하여:
 * 1. localStorage에 verifyme_token 으로 저장
 * 2. URL 파라미터 제거 후 /dashboard 로 이동
 */
function KakaoLoginHandler() {
  const [, navigate] = useLocation();

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const kakaoToken = params.get("kakao_token");
    if (kakaoToken) {
      localStorage.setItem("verifyme_token", kakaoToken);
      window.history.replaceState({}, "", window.location.pathname);
      navigate("/dashboard");
    }
  }, [navigate]);

  return null;
}

function Router() {
  return (
    <>
      <ImpersonationHandler />
      <NaverLoginHandler />
      <KakaoLoginHandler />
      <Switch>
        <Route path="/" component={Landing} />
        <Route path="/docs" component={Docs} />
        <Route path="/login" component={Login} />
        <Route path="/signup" component={Signup} />
        <Route path="/dashboard" component={Dashboard} />
        <Route path="/admin" component={Admin} />
        <Route path="/forgot-password" component={ForgotPassword} />
        <Route path="/reset-password" component={ResetPassword} />
        <Route path="/privacy" component={Privacy} />
        <Route path="/verify/danal/:sessionId" component={VerifyDanal} />
        <Route component={NotFound} />
      </Switch>
    </>
  );
}

function App() {
  return (
    <QueryClientProvider client={queryClient}>
      <TooltipProvider>
        <WouterRouter base={import.meta.env.BASE_URL.replace(/\/$/, "")}>
          <Router />
        </WouterRouter>
        <Toaster />
      </TooltipProvider>
    </QueryClientProvider>
  );
}

export default App;
