import { useState, useEffect } from "react";
import { AdminLayout } from "@/components/layout";
import { api, AdminStats, ServerInfo, ApiError } from "@/lib/api";
import {
  Users,
  Activity,
  CheckCircle2,
  XCircle,
  Smartphone,
  MessageSquare,
  Mail,
  Loader2,
  TrendingUp,
  Server,
  RefreshCw,
} from "lucide-react";

function StatCard({
  icon: Icon,
  label,
  value,
  sub,
  color = "text-primary",
}: {
  icon: React.ComponentType<{ className?: string }>;
  label: string;
  value: string | number;
  sub?: string;
  color?: string;
}) {
  return (
    <div className="bg-card border border-border rounded-xl p-5">
      <div className="flex items-center justify-between mb-3">
        <span className="text-xs font-medium text-muted-foreground uppercase tracking-wider">{label}</span>
        <div className={`p-2 rounded-lg bg-current/10 ${color}`}>
          <Icon className="h-4 w-4" />
        </div>
      </div>
      <p className="text-2xl font-bold text-foreground">{value.toLocaleString()}</p>
      {sub && <p className="text-xs text-muted-foreground mt-1">{sub}</p>}
    </div>
  );
}

export default function DashboardPage() {
  const [stats, setStats] = useState<AdminStats | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [serverInfo, setServerInfo] = useState<ServerInfo | null>(null);
  const [serverIpLoading, setServerIpLoading] = useState(true);

  useEffect(() => {
    api.stats()
      .then(setStats)
      .catch((err) => setError(err instanceof ApiError ? err.message : "로딩 실패"))
      .finally(() => setLoading(false));
  }, []);

  const fetchServerIp = () => {
    setServerIpLoading(true);
    api.serverInfo()
      .then(setServerInfo)
      .catch(() => setServerInfo({ ip: null }))
      .finally(() => setServerIpLoading(false));
  };

  useEffect(() => { fetchServerIp(); }, []);

  const verifiedCount = stats?.byStatus?.["verified"] ?? 0;
  const failedCount = stats?.byStatus?.["failed"] ?? 0;
  const successRate =
    stats && verifiedCount + failedCount > 0
      ? Math.round((verifiedCount / (verifiedCount + failedCount)) * 100)
      : 0;

  return (
    <AdminLayout>
      <div className="p-8 max-w-5xl mx-auto">
        <div className="mb-8 flex items-start justify-between gap-4">
          <div>
            <h1 className="text-2xl font-bold text-foreground">대시보드</h1>
            <p className="text-sm text-muted-foreground mt-1">시스템 전체 통계</p>
          </div>

          {/* 운영 서버 공인 IP */}
          <div className="bg-card border border-border rounded-xl px-4 py-3 flex items-center gap-3 min-w-[220px]">
            <div className="p-2 rounded-lg bg-slate-400/10 text-slate-400 flex-shrink-0">
              <Server className="h-4 w-4" />
            </div>
            <div className="min-w-0">
              <p className="text-[10px] font-medium text-muted-foreground uppercase tracking-wider mb-0.5">운영 서버 IP</p>
              {serverIpLoading ? (
                <Loader2 className="h-4 w-4 animate-spin text-muted-foreground" />
              ) : (
                <p className="font-mono text-sm font-semibold text-foreground truncate">
                  {serverInfo?.ip ?? "조회 실패"}
                </p>
              )}
            </div>
            <button
              onClick={fetchServerIp}
              disabled={serverIpLoading}
              className="ml-auto flex-shrink-0 p-1.5 rounded-md hover:bg-muted text-muted-foreground disabled:opacity-40 transition-colors"
              title="새로고침"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${serverIpLoading ? "animate-spin" : ""}`} />
            </button>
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
        ) : stats ? (
          <>
            {/* Top stats */}
            <div className="grid grid-cols-2 lg:grid-cols-4 gap-4 mb-6">
              <StatCard icon={Users} label="총 고객" value={stats.totalUsers} color="text-blue-400" />
              <StatCard icon={Activity} label="총 세션" value={stats.totalSessions} sub={`오늘 ${stats.todaySessions}건`} color="text-violet-400" />
              <StatCard icon={CheckCircle2} label="인증 성공" value={verifiedCount} color="text-emerald-400" />
              <StatCard icon={TrendingUp} label="성공률" value={`${successRate}%`} sub={`실패 ${failedCount}건`} color="text-amber-400" />
            </div>

            {/* Method breakdown */}
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
              <div className="bg-card border border-border rounded-xl p-5">
                <h2 className="text-sm font-semibold text-foreground mb-4">인증 방식별 세션</h2>
                <div className="space-y-3">
                  {[
                    { key: "carrier", label: "통신사 인증", icon: Smartphone, color: "bg-blue-500" },
                    { key: "sms", label: "SMS 역방향", icon: MessageSquare, color: "bg-violet-500" },
                    { key: "email", label: "이메일 인증", icon: Mail, color: "bg-amber-500" },
                  ].map(({ key, label, icon: Icon, color }) => {
                    const count = stats.byMethod?.[key] ?? 0;
                    const pct = stats.totalSessions > 0 ? (count / stats.totalSessions) * 100 : 0;
                    return (
                      <div key={key}>
                        <div className="flex items-center justify-between text-sm mb-1">
                          <div className="flex items-center gap-2 text-foreground">
                            <Icon className="h-3.5 w-3.5 text-muted-foreground" />
                            {label}
                          </div>
                          <span className="font-medium">{count.toLocaleString()}</span>
                        </div>
                        <div className="h-1.5 bg-muted rounded-full overflow-hidden">
                          <div className={`h-full ${color} rounded-full transition-all`} style={{ width: `${pct}%` }} />
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>

              <div className="bg-card border border-border rounded-xl p-5">
                <h2 className="text-sm font-semibold text-foreground mb-4">세션 상태 분포</h2>
                <div className="space-y-2.5">
                  {[
                    { key: "verified", label: "인증 성공", color: "text-emerald-400 bg-emerald-400/10" },
                    { key: "failed", label: "실패", color: "text-red-400 bg-red-400/10" },
                    { key: "expired", label: "만료", color: "text-amber-400 bg-amber-400/10" },
                    { key: "pending", label: "대기 중", color: "text-blue-400 bg-blue-400/10" },
                    { key: "awaiting_otp", label: "OTP 대기", color: "text-violet-400 bg-violet-400/10" },
                  ].map(({ key, label, color }) => {
                    const count = stats.byStatus?.[key] ?? 0;
                    return (
                      <div key={key} className="flex items-center justify-between">
                        <span className={`inline-flex items-center px-2 py-0.5 rounded text-xs font-medium ${color}`}>
                          {label}
                        </span>
                        <span className="text-sm font-medium text-foreground">{count.toLocaleString()}</span>
                      </div>
                    );
                  })}
                </div>
              </div>
            </div>
          </>
        ) : null}
      </div>
    </AdminLayout>
  );
}
