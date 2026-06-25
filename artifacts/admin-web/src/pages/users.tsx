import { useState, useEffect } from "react";
import { AdminLayout } from "@/components/layout";
import { api, AdminUser, ApiError } from "@/lib/api";
import {
  Loader2,
  Search,
  LogIn,
  Shield,
  ShieldOff,
  ChevronDown,
  ExternalLink,
} from "lucide-react";

const PLANS = ["starter", "growth", "scale"];

const PLAN_COLOR: Record<string, string> = {
  starter: "text-slate-400 bg-slate-400/10",
  growth: "text-blue-400 bg-blue-400/10",
  scale: "text-violet-400 bg-violet-400/10",
};

function UserRow({
  user,
  onImpersonate,
  onPlanChange,
  onAdminToggle,
}: {
  user: AdminUser;
  onImpersonate: (u: AdminUser) => void;
  onPlanChange: (u: AdminUser, planId: string) => void;
  onAdminToggle: (u: AdminUser) => void;
}) {
  const [planOpen, setPlanOpen] = useState(false);

  return (
    <tr className="border-t border-border hover:bg-accent/30 transition-colors">
      <td className="px-4 py-3">
        <div className="flex flex-col">
          <span className="text-sm font-medium text-foreground">{user.name}</span>
          <span className="text-xs text-muted-foreground">{user.email}</span>
        </div>
      </td>
      <td className="px-4 py-3 text-sm text-muted-foreground">{user.company}</td>
      <td className="px-4 py-3">
        <div className="relative inline-block">
          <button
            onClick={() => setPlanOpen((v) => !v)}
            className={`inline-flex items-center gap-1 px-2 py-0.5 rounded text-xs font-medium ${PLAN_COLOR[user.planId] ?? "text-muted-foreground bg-muted"}`}
          >
            {user.planId}
            <ChevronDown className="h-3 w-3" />
          </button>
          {planOpen && (
            <div className="absolute left-0 top-full mt-1 z-10 bg-card border border-border rounded-lg shadow-xl py-1 min-w-[100px]">
              {PLANS.map((p) => (
                <button
                  key={p}
                  onClick={() => { onPlanChange(user, p); setPlanOpen(false); }}
                  className={`block w-full text-left px-3 py-1.5 text-xs hover:bg-accent transition-colors ${p === user.planId ? "text-primary font-medium" : "text-foreground"}`}
                >
                  {p}
                </button>
              ))}
            </div>
          )}
        </div>
      </td>
      <td className="px-4 py-3 text-sm text-right text-muted-foreground">
        {user.totalRequests.toLocaleString()}
      </td>
      <td className="px-4 py-3 text-sm text-right text-muted-foreground">
        {user.activeKeyCount}
      </td>
      <td className="px-4 py-3 text-xs text-muted-foreground whitespace-nowrap">
        {new Date(user.createdAt).toLocaleDateString("ko-KR")}
      </td>
      <td className="px-4 py-3">
        <div className="flex items-center gap-2 justify-end">
          {/* Admin toggle */}
          <button
            onClick={() => onAdminToggle(user)}
            title={user.isAdmin ? "관리자 권한 해제" : "관리자 권한 부여"}
            className={`p-1.5 rounded-md transition-colors ${
              user.isAdmin
                ? "text-amber-400 bg-amber-400/10 hover:bg-amber-400/20"
                : "text-muted-foreground hover:bg-accent"
            }`}
          >
            {user.isAdmin ? <Shield className="h-3.5 w-3.5" /> : <ShieldOff className="h-3.5 w-3.5" />}
          </button>
          {/* Impersonate */}
          <button
            onClick={() => onImpersonate(user)}
            title="위장로그인"
            className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-md text-xs font-medium bg-primary/10 text-primary hover:bg-primary/20 transition-colors"
          >
            <LogIn className="h-3 w-3" />
            위장로그인
          </button>
        </div>
      </td>
    </tr>
  );
}

export default function UsersPage() {
  const [users, setUsers] = useState<AdminUser[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  const [impersonating, setImpersonating] = useState<string | null>(null);
  const [toast, setToast] = useState<{ msg: string; ok: boolean } | null>(null);

  const showToast = (msg: string, ok = true) => {
    setToast({ msg, ok });
    setTimeout(() => setToast(null), 3000);
  };

  useEffect(() => {
    api.users()
      .then(setUsers)
      .catch((err) => setError(err instanceof ApiError ? err.message : "로딩 실패"))
      .finally(() => setLoading(false));
  }, []);

  const filtered = users.filter(
    (u) =>
      u.email.toLowerCase().includes(search.toLowerCase()) ||
      u.name.toLowerCase().includes(search.toLowerCase()) ||
      u.company.toLowerCase().includes(search.toLowerCase()),
  );

  const handleImpersonate = async (user: AdminUser) => {
    setImpersonating(user.id);
    try {
      const res = await api.impersonate(user.id);
      // Open main app with impersonation token in new tab
      // 프로덕션: admin.verify.me.kr → verify.me.kr
      // 개발 (Replit 경로 라우팅): /admin-web/ → /verifyme-web/
      const isAdminSubdomain = window.location.hostname.startsWith("admin.");
      const mainAppBase = isAdminSubdomain
        ? `${window.location.protocol}//${window.location.hostname.replace(/^admin\./, "")}`
        : `${window.location.origin}/verifyme-web`;
      const url = `${mainAppBase}/dashboard?impersonate_token=${res.token}`;
      window.open(url, "_blank");
      showToast(`${user.name}(${user.email}) 계정으로 위장로그인 중`);
    } catch (err) {
      showToast(err instanceof ApiError ? err.message : "위장로그인 실패", false);
    } finally {
      setImpersonating(null);
    }
  };

  const handlePlanChange = async (user: AdminUser, planId: string) => {
    try {
      await api.setPlan(user.id, planId);
      setUsers((prev) => prev.map((u) => (u.id === user.id ? { ...u, planId } : u)));
      showToast(`${user.email} 플랜 → ${planId}`);
    } catch {
      showToast("플랜 변경 실패", false);
    }
  };

  const handleAdminToggle = async (user: AdminUser) => {
    try {
      const res = await api.setAdmin(user.id, !user.isAdmin);
      setUsers((prev) => prev.map((u) => (u.id === user.id ? { ...u, isAdmin: res.isAdmin } : u)));
      showToast(`${user.email} 관리자 권한 ${res.isAdmin ? "부여" : "해제"}`);
    } catch {
      showToast("권한 변경 실패", false);
    }
  };

  return (
    <AdminLayout>
      <div className="p-8 max-w-7xl mx-auto">
        <div className="flex items-center justify-between mb-6">
          <div>
            <h1 className="text-2xl font-bold text-foreground">고객 계정</h1>
            <p className="text-sm text-muted-foreground mt-1">총 {users.length}명</p>
          </div>
          {/* Search */}
          <div className="relative">
            <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
            <input
              type="text"
              placeholder="이름, 이메일, 회사 검색..."
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              className="pl-9 pr-4 py-2 rounded-lg bg-card border border-border text-sm text-foreground placeholder:text-muted-foreground focus:outline-none focus:ring-2 focus:ring-primary/50 w-64"
            />
          </div>
        </div>

        {loading ? (
          <div className="flex items-center justify-center py-24">
            <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />
          </div>
        ) : error ? (
          <div className="rounded-xl bg-destructive/10 border border-destructive/20 p-4 text-sm text-destructive">
            {error}
          </div>
        ) : (
          <div className="bg-card border border-border rounded-xl overflow-hidden">
            <table className="w-full">
              <thead>
                <tr className="bg-muted/40">
                  <th className="px-4 py-3 text-left text-xs font-medium text-muted-foreground uppercase tracking-wider">고객</th>
                  <th className="px-4 py-3 text-left text-xs font-medium text-muted-foreground uppercase tracking-wider">회사</th>
                  <th className="px-4 py-3 text-left text-xs font-medium text-muted-foreground uppercase tracking-wider">플랜</th>
                  <th className="px-4 py-3 text-right text-xs font-medium text-muted-foreground uppercase tracking-wider">누적 요청</th>
                  <th className="px-4 py-3 text-right text-xs font-medium text-muted-foreground uppercase tracking-wider">API키</th>
                  <th className="px-4 py-3 text-left text-xs font-medium text-muted-foreground uppercase tracking-wider">가입일</th>
                  <th className="px-4 py-3 text-right text-xs font-medium text-muted-foreground uppercase tracking-wider">작업</th>
                </tr>
              </thead>
              <tbody>
                {filtered.length === 0 ? (
                  <tr>
                    <td colSpan={7} className="py-16 text-center text-sm text-muted-foreground">
                      검색 결과가 없습니다
                    </td>
                  </tr>
                ) : (
                  filtered.map((user) => (
                    <UserRow
                      key={user.id}
                      user={user}
                      onImpersonate={(u) => void handleImpersonate(u)}
                      onPlanChange={(u, p) => void handlePlanChange(u, p)}
                      onAdminToggle={(u) => void handleAdminToggle(u)}
                    />
                  ))
                )}
              </tbody>
            </table>
          </div>
        )}

        {/* Impersonating indicator */}
        {impersonating && (
          <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50">
            <div className="bg-card border border-border rounded-xl p-6 flex items-center gap-4">
              <Loader2 className="h-5 w-5 animate-spin text-primary" />
              <span className="text-sm font-medium text-foreground">위장 토큰 발급 중...</span>
            </div>
          </div>
        )}

        {/* Toast */}
        {toast && (
          <div
            className={`fixed bottom-6 right-6 z-50 flex items-center gap-3 px-4 py-3 rounded-xl border text-sm font-medium shadow-lg transition-all ${
              toast.ok
                ? "bg-emerald-950 border-emerald-800 text-emerald-300"
                : "bg-red-950 border-red-800 text-red-300"
            }`}
          >
            {toast.ok ? <ExternalLink className="h-4 w-4" /> : null}
            {toast.msg}
          </div>
        )}
      </div>
    </AdminLayout>
  );
}
