import { useState, useEffect } from "react";
import { AdminLayout } from "@/components/layout";
import { api, AdminSession, ApiError } from "@/lib/api";
import { Loader2, Search, Smartphone, MessageSquare, Mail, Activity, Wrench, X, CheckCircle2, AlertCircle } from "lucide-react";

const STATUS_STYLE: Record<string, string> = {
  verified: "text-emerald-400 bg-emerald-400/10",
  failed: "text-red-400 bg-red-400/10",
  expired: "text-amber-400 bg-amber-400/10",
  pending: "text-blue-400 bg-blue-400/10",
  awaiting_otp: "text-violet-400 bg-violet-400/10",
};

const STATUS_LABEL: Record<string, string> = {
  verified: "성공",
  failed: "실패",
  expired: "만료",
  pending: "대기",
  awaiting_otp: "OTP 대기",
};

const METHOD_ICON: Record<string, React.ComponentType<{ className?: string }>> = {
  carrier: Smartphone,
  sms: MessageSquare,
  email: Mail,
};

const METHOD_LABEL: Record<string, string> = {
  carrier: "통신사",
  sms: "SMS",
  email: "이메일",
};

function ForceVerifyDialog({ onClose, onDone }: { onClose: () => void; onDone: () => void }) {
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [bodyCode, setBodyCode] = useState("");
  const [loading, setLoading] = useState(false);
  const [result, setResult] = useState<{ ok: boolean; message: string } | null>(null);

  const submit = async () => {
    if (!from.trim() || !to.trim() || !bodyCode.trim()) return;
    setLoading(true);
    setResult(null);
    try {
      const r = await api.emailForceVerify({ from: from.trim(), to: to.trim(), bodyCode: bodyCode.trim() });
      setResult({ ok: r.ok, message: r.message });
      if (r.ok) setTimeout(onDone, 1500);
    } catch (err) {
      const msg = err instanceof ApiError ? err.message : "오류가 발생했습니다";
      setResult({ ok: false, message: msg });
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-sm" onClick={onClose}>
      <div
        className="bg-card border border-border rounded-2xl shadow-2xl w-full max-w-md mx-4 p-6"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between mb-5">
          <div>
            <h2 className="text-base font-semibold text-foreground">이메일 수동 인증 처리</h2>
            <p className="text-xs text-muted-foreground mt-0.5">
              Resend 웹훅 미설정 시 Resend에서 수신한 이메일 정보를 직접 입력해 인증을 완료합니다
            </p>
          </div>
          <button onClick={onClose} className="p-1.5 rounded-lg hover:bg-accent text-muted-foreground">
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="space-y-4">
          <div>
            <label className="text-xs font-medium text-muted-foreground uppercase tracking-wide block mb-1.5">
              발신 주소 (From) — 통신사 발신
            </label>
            <input
              type="text"
              value={from}
              onChange={(e) => setFrom(e.target.value)}
              placeholder="01090557017@mmsmail.uplus.co.kr"
              className="w-full bg-background border border-border rounded-lg px-3 py-2 text-sm text-foreground placeholder:text-muted-foreground/50 focus:outline-none focus:ring-2 focus:ring-primary/50 font-mono"
            />
            <p className="text-xs text-muted-foreground mt-1">
              LGU+: @mmsmail.uplus.co.kr · SKT: @vmms.nate.com · KT: @mms.kt.co.kr
            </p>
          </div>

          <div>
            <label className="text-xs font-medium text-muted-foreground uppercase tracking-wide block mb-1.5">
              수신 주소 (To) — verime.kr 수신
            </label>
            <input
              type="text"
              value={to}
              onChange={(e) => setTo(e.target.value)}
              placeholder="01090557017@verime.kr"
              className="w-full bg-background border border-border rounded-lg px-3 py-2 text-sm text-foreground placeholder:text-muted-foreground/50 focus:outline-none focus:ring-2 focus:ring-primary/50 font-mono"
            />
          </div>

          <div>
            <label className="text-xs font-medium text-muted-foreground uppercase tracking-wide block mb-1.5">
              인증 코드 (4자리 숫자)
            </label>
            <input
              type="text"
              value={bodyCode}
              onChange={(e) => setBodyCode(e.target.value)}
              placeholder="1946"
              maxLength={4}
              className="w-full bg-background border border-border rounded-lg px-3 py-2 text-sm text-foreground placeholder:text-muted-foreground/50 focus:outline-none focus:ring-2 focus:ring-primary/50 font-mono tracking-widest"
            />
          </div>

          {result && (
            <div className={`flex items-start gap-2.5 rounded-lg px-3 py-2.5 text-sm ${result.ok ? "bg-emerald-500/10 text-emerald-400" : "bg-red-500/10 text-red-400"}`}>
              {result.ok
                ? <CheckCircle2 className="h-4 w-4 mt-0.5 shrink-0" />
                : <AlertCircle className="h-4 w-4 mt-0.5 shrink-0" />}
              <span>{result.message}</span>
            </div>
          )}

          <button
            onClick={submit}
            disabled={loading || !from.trim() || !to.trim() || !bodyCode.trim()}
            className="w-full py-2.5 rounded-lg bg-primary text-primary-foreground text-sm font-medium disabled:opacity-40 disabled:cursor-not-allowed flex items-center justify-center gap-2"
          >
            {loading ? <Loader2 className="h-4 w-4 animate-spin" /> : null}
            수동 인증 처리
          </button>
        </div>
      </div>
    </div>
  );
}

export default function SessionsPage() {
  const [sessions, setSessions] = useState<AdminSession[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  const [showForceVerify, setShowForceVerify] = useState(false);

  const loadSessions = () => {
    setLoading(true);
    api.sessions(200)
      .then(setSessions)
      .catch((err) => setError(err instanceof ApiError ? err.message : "로딩 실패"))
      .finally(() => setLoading(false));
  };

  useEffect(() => { loadSessions(); }, []);

  const filtered = sessions.filter(
    (s) =>
      (s.userEmail?.toLowerCase().includes(search.toLowerCase()) ?? false) ||
      (s.userName?.toLowerCase().includes(search.toLowerCase()) ?? false) ||
      s.method.includes(search.toLowerCase()) ||
      s.status.includes(search.toLowerCase()),
  );

  return (
    <AdminLayout>
      {showForceVerify && (
        <ForceVerifyDialog
          onClose={() => setShowForceVerify(false)}
          onDone={() => { setShowForceVerify(false); loadSessions(); }}
        />
      )}

      <div className="p-8 max-w-7xl mx-auto">
        <div className="flex items-center justify-between mb-6">
          <div>
            <h1 className="text-2xl font-bold text-foreground">인증 세션</h1>
            <p className="text-sm text-muted-foreground mt-1">최근 200건</p>
          </div>
          <div className="flex items-center gap-3">
            <button
              onClick={() => setShowForceVerify(true)}
              className="flex items-center gap-1.5 px-3 py-2 rounded-lg bg-amber-500/10 border border-amber-500/20 text-amber-400 text-sm font-medium hover:bg-amber-500/20 transition-colors"
              title="Resend 웹훅 없이 이메일 인증 수동 처리"
            >
              <Wrench className="h-3.5 w-3.5" />
              이메일 수동 인증
            </button>
            <div className="relative">
              <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
              <input
                type="text"
                placeholder="이메일, 방식, 상태 검색..."
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                className="pl-9 pr-4 py-2 rounded-lg bg-card border border-border text-sm text-foreground placeholder:text-muted-foreground focus:outline-none focus:ring-2 focus:ring-primary/50 w-64"
              />
            </div>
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
                  <th className="px-4 py-3 text-left text-xs font-medium text-muted-foreground uppercase tracking-wider">방식</th>
                  <th className="px-4 py-3 text-left text-xs font-medium text-muted-foreground uppercase tracking-wider">상태</th>
                  <th className="px-4 py-3 text-left text-xs font-medium text-muted-foreground uppercase tracking-wider">전화번호</th>
                  <th className="px-4 py-3 text-left text-xs font-medium text-muted-foreground uppercase tracking-wider">생성</th>
                  <th className="px-4 py-3 text-left text-xs font-medium text-muted-foreground uppercase tracking-wider">인증완료</th>
                </tr>
              </thead>
              <tbody>
                {filtered.length === 0 ? (
                  <tr>
                    <td colSpan={6} className="py-16 text-center text-sm text-muted-foreground">
                      세션이 없습니다
                    </td>
                  </tr>
                ) : (
                  filtered.map((s) => {
                    const Icon = METHOD_ICON[s.method] ?? Activity;
                    return (
                      <tr key={s.id} className="border-t border-border hover:bg-accent/30 transition-colors">
                        <td className="px-4 py-3">
                          <div className="flex flex-col">
                            <span className="text-sm font-medium text-foreground">{s.userName ?? "—"}</span>
                            <span className="text-xs text-muted-foreground">{s.userEmail ?? "—"}</span>
                          </div>
                        </td>
                        <td className="px-4 py-3">
                          <div className="flex items-center gap-1.5 text-sm text-muted-foreground">
                            <Icon className="h-3.5 w-3.5" />
                            {METHOD_LABEL[s.method] ?? s.method}
                          </div>
                        </td>
                        <td className="px-4 py-3">
                          <span className={`inline-flex px-2 py-0.5 rounded text-xs font-medium ${STATUS_STYLE[s.status] ?? "text-muted-foreground bg-muted"}`}>
                            {STATUS_LABEL[s.status] ?? s.status}
                          </span>
                        </td>
                        <td className="px-4 py-3 text-sm font-mono text-muted-foreground">
                          {s.phone ?? "—"}
                        </td>
                        <td className="px-4 py-3 text-xs text-muted-foreground whitespace-nowrap">
                          {new Date(s.createdAt).toLocaleString("ko-KR", {
                            month: "2-digit", day: "2-digit",
                            hour: "2-digit", minute: "2-digit",
                          })}
                        </td>
                        <td className="px-4 py-3 text-xs text-muted-foreground whitespace-nowrap">
                          {s.verifiedAt
                            ? new Date(s.verifiedAt).toLocaleString("ko-KR", {
                                month: "2-digit", day: "2-digit",
                                hour: "2-digit", minute: "2-digit",
                              })
                            : "—"}
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </AdminLayout>
  );
}
