/**
 * 어드민 페이지 (/admin)
 * isAdmin=true 유저만 접근 가능. JWT 로 API 호출.
 *
 * 탭:
 *  - 개요 (시스템 통계)
 *  - 유저 관리 (플랜 변경, 어드민 권한 토글)
 *  - 최근 세션
 */

import { useState, useEffect, useCallback } from "react";
import { useLocation } from "wouter";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Users,
  Activity,
  ShieldCheck,
  CheckCircle2,
  XCircle,
  Clock,
  Loader2,
  RefreshCw,
  Crown,
  LayoutDashboard,
  LogOut,
} from "lucide-react";

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------
interface AdminUser {
  id: string;
  email: string;
  name: string;
  company: string;
  planId: string;
  isAdmin: boolean;
  createdAt: string;
  totalRequests: number;
  activeKeyCount: number;
}

interface AdminStats {
  totalUsers: number;
  totalSessions: number;
  todaySessions: number;
  byMethod: Record<string, number>;
  byStatus: Record<string, number>;
}

interface AdminSession {
  id: string;
  userEmail: string | null;
  userName: string | null;
  method: string;
  status: string;
  phone: string | null;
  createdAt: string;
  verifiedAt: string | null;
}

type AdminTab = "stats" | "users" | "sessions";

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------
function getToken(): string | null {
  try {
    return localStorage.getItem("verifyme_token");
  } catch {
    return null;
  }
}

function authHeaders(): HeadersInit {
  const token = getToken();
  return token ? { Authorization: `Bearer ${token}` } : {};
}

async function apiFetch<T>(path: string, options: RequestInit = {}): Promise<T> {
  const res = await fetch(path, {
    ...options,
    headers: { ...authHeaders(), ...(options.headers as Record<string, string> ?? {}) },
  });
  if (res.status === 401) throw new Error("UNAUTHORIZED");
  if (res.status === 403) throw new Error("FORBIDDEN");
  const data = await res.json() as T;
  if (!res.ok) throw new Error((data as { error?: string }).error ?? `HTTP ${res.status}`);
  return data;
}

function planBadge(planId: string) {
  const map: Record<string, { label: string; cls: string }> = {
    enterprise: { label: "Enterprise", cls: "bg-purple-500/15 text-purple-700 dark:text-purple-300 border-purple-500/30" },
    pro:        { label: "Pro",        cls: "bg-blue-500/15 text-blue-700 dark:text-blue-300 border-blue-500/30" },
    starter:    { label: "Starter",    cls: "bg-gray-500/15 text-gray-700 dark:text-gray-300 border-gray-500/30" },
  };
  const p = map[planId] ?? { label: planId, cls: "" };
  return <Badge className={`text-xs ${p.cls}`}>{p.label}</Badge>;
}

function statusBadge(status: string) {
  if (status === "verified")
    return <Badge className="bg-green-500/15 text-green-700 dark:text-green-400 border-green-500/30 text-xs">완료</Badge>;
  if (status === "failed")
    return <Badge variant="destructive" className="text-xs">실패</Badge>;
  if (status === "expired")
    return <Badge variant="secondary" className="text-xs">만료</Badge>;
  if (status === "awaiting_otp")
    return <Badge className="bg-amber-500/15 text-amber-700 border-amber-500/30 text-xs">OTP대기</Badge>;
  return <Badge variant="outline" className="text-xs">{status}</Badge>;
}

function methodLabel(method: string) {
  return { carrier: "통신사", sms: "SMS", email: "이메일" }[method] ?? method;
}

function fmtDate(iso: string) {
  return new Date(iso).toLocaleString("ko-KR", {
    month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit",
  });
}

// ---------------------------------------------------------------------------
// Stats Tab
// ---------------------------------------------------------------------------
function StatsTab({ stats, loading }: { stats: AdminStats | null; loading: boolean }) {
  if (loading) {
    return (
      <div className="flex items-center justify-center py-20">
        <Loader2 className="h-8 w-8 animate-spin text-muted-foreground" />
      </div>
    );
  }
  if (!stats) return null;

  const cards = [
    { label: "전체 유저", value: stats.totalUsers, icon: <Users className="h-5 w-5 text-blue-500" /> },
    { label: "전체 인증 세션", value: stats.totalSessions, icon: <Activity className="h-5 w-5 text-purple-500" /> },
    { label: "오늘 인증 요청", value: stats.todaySessions, icon: <Clock className="h-5 w-5 text-amber-500" /> },
    {
      label: "인증 완료율",
      value: stats.totalSessions > 0
        ? `${Math.round(((stats.byStatus["verified"] ?? 0) / stats.totalSessions) * 100)}%`
        : "—",
      icon: <CheckCircle2 className="h-5 w-5 text-green-500" />,
    },
  ];

  return (
    <div className="space-y-6">
      <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
        {cards.map((c) => (
          <Card key={c.label}>
            <CardContent className="pt-5">
              <div className="flex items-start justify-between">
                <div>
                  <p className="text-xs text-muted-foreground mb-1">{c.label}</p>
                  <p className="text-2xl font-bold">{c.value}</p>
                </div>
                {c.icon}
              </div>
            </CardContent>
          </Card>
        ))}
      </div>

      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        <Card>
          <CardHeader className="pb-3">
            <CardTitle className="text-sm font-medium">방식별 세션</CardTitle>
          </CardHeader>
          <CardContent className="space-y-3">
            {Object.entries(stats.byMethod).map(([method, cnt]) => (
              <div key={method} className="flex items-center justify-between">
                <span className="text-sm text-muted-foreground">{methodLabel(method)}</span>
                <span className="font-mono font-semibold">{cnt.toLocaleString()}</span>
              </div>
            ))}
          </CardContent>
        </Card>
        <Card>
          <CardHeader className="pb-3">
            <CardTitle className="text-sm font-medium">상태별 세션</CardTitle>
          </CardHeader>
          <CardContent className="space-y-3">
            {Object.entries(stats.byStatus).map(([st, cnt]) => (
              <div key={st} className="flex items-center justify-between">
                {statusBadge(st)}
                <span className="font-mono font-semibold">{cnt.toLocaleString()}</span>
              </div>
            ))}
          </CardContent>
        </Card>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Users Tab
// ---------------------------------------------------------------------------
function UsersTab({ users, loading, onRefresh }: { users: AdminUser[]; loading: boolean; onRefresh: () => void }) {
  const [updating, setUpdating] = useState<string | null>(null);

  const changePlan = useCallback(async (userId: string, planId: string) => {
    setUpdating(userId);
    try {
      await apiFetch(`/api/admin/users/${userId}/plan`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ planId }),
      });
      onRefresh();
    } catch (e) {
      alert((e as Error).message);
    } finally {
      setUpdating(null);
    }
  }, [onRefresh]);

  const toggleAdmin = useCallback(async (userId: string, current: boolean) => {
    if (!confirm(`이 유저의 어드민 권한을 ${current ? "해제" : "부여"}하시겠습니까?`)) return;
    setUpdating(userId);
    try {
      await apiFetch(`/api/admin/users/${userId}/admin`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ isAdmin: !current }),
      });
      onRefresh();
    } catch (e) {
      alert((e as Error).message);
    } finally {
      setUpdating(null);
    }
  }, [onRefresh]);

  if (loading) {
    return (
      <div className="flex items-center justify-center py-20">
        <Loader2 className="h-8 w-8 animate-spin text-muted-foreground" />
      </div>
    );
  }

  return (
    <div className="overflow-x-auto rounded-lg border border-border">
      <table className="w-full text-sm">
        <thead className="bg-muted/50">
          <tr>
            {["이름 / 이메일", "회사", "플랜", "요청", "API키", "가입일", "권한", ""].map((h) => (
              <th key={h} className="text-left px-4 py-3 font-medium text-muted-foreground text-xs whitespace-nowrap">
                {h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody className="divide-y divide-border">
          {users.map((u) => (
            <tr key={u.id} className="hover:bg-muted/30 transition-colors">
              <td className="px-4 py-3">
                <div className="flex items-center gap-1.5">
                  {u.isAdmin && <Crown className="h-3.5 w-3.5 text-amber-500 flex-shrink-0" />}
                  <div>
                    <p className="font-medium text-foreground">{u.name}</p>
                    <p className="text-xs text-muted-foreground">{u.email}</p>
                  </div>
                </div>
              </td>
              <td className="px-4 py-3 text-muted-foreground">{u.company}</td>
              <td className="px-4 py-3">
                <select
                  value={u.planId}
                  onChange={(e) => void changePlan(u.id, e.target.value)}
                  disabled={updating === u.id}
                  className="rounded border border-input bg-background px-2 py-1 text-xs focus:outline-none focus:ring-1 focus:ring-ring"
                >
                  <option value="starter">Starter</option>
                  <option value="pro">Pro</option>
                  <option value="enterprise">Enterprise</option>
                </select>
              </td>
              <td className="px-4 py-3 font-mono text-right">{u.totalRequests.toLocaleString()}</td>
              <td className="px-4 py-3 text-center">{u.activeKeyCount}</td>
              <td className="px-4 py-3 text-muted-foreground text-xs whitespace-nowrap">
                {fmtDate(u.createdAt)}
              </td>
              <td className="px-4 py-3">
                {u.isAdmin ? (
                  <Badge className="bg-amber-500/15 text-amber-700 dark:text-amber-300 border-amber-500/30 text-xs gap-1">
                    <Crown className="h-3 w-3" /> Admin
                  </Badge>
                ) : (
                  <Badge variant="outline" className="text-xs">User</Badge>
                )}
              </td>
              <td className="px-4 py-3">
                <Button
                  variant="ghost"
                  size="sm"
                  className="text-xs h-7"
                  disabled={updating === u.id}
                  onClick={() => void toggleAdmin(u.id, u.isAdmin)}
                >
                  {updating === u.id ? (
                    <Loader2 className="h-3 w-3 animate-spin" />
                  ) : u.isAdmin ? "해제" : "어드민"}
                </Button>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      {users.length === 0 && (
        <p className="text-center py-10 text-muted-foreground text-sm">유저 없음</p>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Sessions Tab
// ---------------------------------------------------------------------------
function SessionsTab({ sessions, loading }: { sessions: AdminSession[]; loading: boolean }) {
  if (loading) {
    return (
      <div className="flex items-center justify-center py-20">
        <Loader2 className="h-8 w-8 animate-spin text-muted-foreground" />
      </div>
    );
  }

  return (
    <div className="overflow-x-auto rounded-lg border border-border">
      <table className="w-full text-sm">
        <thead className="bg-muted/50">
          <tr>
            {["유저", "방식", "상태", "번호", "요청 시각", "완료 시각"].map((h) => (
              <th key={h} className="text-left px-4 py-3 font-medium text-muted-foreground text-xs whitespace-nowrap">
                {h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody className="divide-y divide-border">
          {sessions.map((s) => (
            <tr key={s.id} className="hover:bg-muted/30 transition-colors">
              <td className="px-4 py-3">
                <p className="font-medium text-xs">{s.userName ?? "—"}</p>
                <p className="text-xs text-muted-foreground">{s.userEmail ?? "—"}</p>
              </td>
              <td className="px-4 py-3">
                <Badge variant="outline" className="text-xs">{methodLabel(s.method)}</Badge>
              </td>
              <td className="px-4 py-3">{statusBadge(s.status)}</td>
              <td className="px-4 py-3 font-mono text-xs text-muted-foreground">{s.phone ?? "—"}</td>
              <td className="px-4 py-3 text-xs text-muted-foreground whitespace-nowrap">
                {fmtDate(s.createdAt)}
              </td>
              <td className="px-4 py-3 text-xs text-muted-foreground whitespace-nowrap">
                {s.verifiedAt ? fmtDate(s.verifiedAt) : "—"}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      {sessions.length === 0 && (
        <p className="text-center py-10 text-muted-foreground text-sm">세션 없음</p>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Admin Page
// ---------------------------------------------------------------------------
export default function AdminPage() {
  const [, navigate] = useLocation();
  const [tab, setTab] = useState<AdminTab>("stats");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [stats, setStats] = useState<AdminStats | null>(null);
  const [users, setUsers] = useState<AdminUser[]>([]);
  const [sessions, setSessions] = useState<AdminSession[]>([]);

  const loadAll = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [s, u, sess] = await Promise.all([
        apiFetch<AdminStats>("/api/admin/stats"),
        apiFetch<AdminUser[]>("/api/admin/users"),
        apiFetch<AdminSession[]>("/api/admin/sessions"),
      ]);
      setStats(s);
      setUsers(u);
      setSessions(sess);
    } catch (e: unknown) {
      const msg = (e as Error).message;
      if (msg === "UNAUTHORIZED") {
        navigate("/login");
      } else if (msg === "FORBIDDEN") {
        setError("이 페이지는 관리자만 접근할 수 있습니다.");
      } else {
        setError(msg);
      }
    } finally {
      setLoading(false);
    }
  }, [navigate]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  const TABS: { id: AdminTab; label: string; icon: React.ReactNode }[] = [
    { id: "stats",    label: "시스템 통계", icon: <Activity className="h-4 w-4" /> },
    { id: "users",    label: `유저 관리 (${users.length})`, icon: <Users className="h-4 w-4" /> },
    { id: "sessions", label: "최근 세션", icon: <Clock className="h-4 w-4" /> },
  ];

  if (error) {
    return (
      <div className="min-h-screen flex flex-col items-center justify-center gap-4">
        <ShieldCheck className="h-12 w-12 text-destructive/50" />
        <p className="text-destructive font-medium">{error}</p>
        <Button variant="outline" onClick={() => navigate("/dashboard")}>
          대시보드로 이동
        </Button>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-background">
      {/* Header */}
      <header className="border-b border-border bg-background/80 backdrop-blur sticky top-0 z-10">
        <div className="max-w-7xl mx-auto px-6 h-14 flex items-center justify-between">
          <div className="flex items-center gap-3">
            <Crown className="h-5 w-5 text-amber-500" />
            <span className="font-semibold text-foreground">Verifyme Admin</span>
            <Badge className="bg-amber-500/15 text-amber-700 dark:text-amber-300 border-amber-500/30 text-xs">
              관리자 전용
            </Badge>
          </div>
          <div className="flex items-center gap-2">
            <Button
              variant="ghost"
              size="sm"
              className="gap-1.5 text-muted-foreground"
              onClick={() => void loadAll()}
              disabled={loading}
            >
              <RefreshCw className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`} />
              새로고침
            </Button>
            <Button
              variant="ghost"
              size="sm"
              className="gap-1.5 text-muted-foreground"
              onClick={() => navigate("/dashboard")}
            >
              <LayoutDashboard className="h-3.5 w-3.5" />
              대시보드
            </Button>
          </div>
        </div>
      </header>

      <main className="max-w-7xl mx-auto px-6 py-8 space-y-6">
        {/* Tab nav */}
        <div className="flex gap-1 border-b border-border">
          {TABS.map((t) => (
            <button
              key={t.id}
              onClick={() => setTab(t.id)}
              className={`flex items-center gap-2 px-4 py-2.5 text-sm font-medium border-b-2 transition-colors -mb-px ${
                tab === t.id
                  ? "border-primary text-primary"
                  : "border-transparent text-muted-foreground hover:text-foreground"
              }`}
            >
              {t.icon}
              {t.label}
            </button>
          ))}
        </div>

        {/* Content */}
        {tab === "stats" && <StatsTab stats={stats} loading={loading} />}
        {tab === "users" && <UsersTab users={users} loading={loading} onRefresh={loadAll} />}
        {tab === "sessions" && <SessionsTab sessions={sessions} loading={loading} />}
      </main>
    </div>
  );
}
