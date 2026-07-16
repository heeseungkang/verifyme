import { Switch, Route, Router as WouterRouter, useLocation } from "wouter";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useEffect } from "react";
import { isLoggedIn } from "@/lib/api";
import LoginPage from "@/pages/login";
import DashboardPage from "@/pages/dashboard";
import UsersPage from "@/pages/users";
import SessionsPage from "@/pages/sessions";
import SmsReceiverPage from "@/pages/sms-receiver";
import FinauthSetupPage from "@/pages/finauth-setup";
import SettingsPage from "@/pages/settings";

const queryClient = new QueryClient();

function AuthGuard({ children }: { children: React.ReactNode }) {
  const [, navigate] = useLocation();

  useEffect(() => {
    if (!isLoggedIn()) {
      navigate("/login");
    }
  }, [navigate]);

  if (!isLoggedIn()) return null;
  return <>{children}</>;
}

function Router() {
  return (
    <Switch>
      <Route path="/login" component={LoginPage} />
      <Route path="/">
        {() => (
          <AuthGuard>
            <DashboardPage />
          </AuthGuard>
        )}
      </Route>
      <Route path="/users">
        {() => (
          <AuthGuard>
            <UsersPage />
          </AuthGuard>
        )}
      </Route>
      <Route path="/sessions">
        {() => (
          <AuthGuard>
            <SessionsPage />
          </AuthGuard>
        )}
      </Route>
      <Route path="/sms-receiver">
        {() => (
          <AuthGuard>
            <SmsReceiverPage />
          </AuthGuard>
        )}
      </Route>
      <Route path="/finauth-setup">
        {() => (
          <AuthGuard>
            <FinauthSetupPage />
          </AuthGuard>
        )}
      </Route>
      <Route path="/settings">
        {() => (
          <AuthGuard>
            <SettingsPage />
          </AuthGuard>
        )}
      </Route>
      <Route>
        {() => {
          const [, navigate] = useLocation();
          useEffect(() => navigate("/"), [navigate]);
          return null;
        }}
      </Route>
    </Switch>
  );
}

function App() {
  return (
    <QueryClientProvider client={queryClient}>
      <WouterRouter base={import.meta.env.BASE_URL.replace(/\/$/, "")}>
        <Router />
      </WouterRouter>
    </QueryClientProvider>
  );
}

export default App;
