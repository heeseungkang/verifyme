import { AdminLayout } from "@/components/layout";
import { useState, useEffect, useCallback } from "react";
import { Copy, Check, Download, Terminal, Smartphone, Wifi, Shield, Plus, Trash2, KeyRound, Activity, AlertTriangle, CheckCircle2, RefreshCw, TrendingUp, Server, Loader2, Send, BarChart3 } from "lucide-react";
import { api, type SmsDevice, type SmsDeviceCreated, type SmsProbeStatus, type SmsProbeResult, type ServerInfo } from "@/lib/api";

const PROD_WEBHOOK_URL = "https://api.verify.me.kr/api/v1/sms/webhook";
const DEV_WEBHOOK_URL  = `${window.location.origin.replace("admin.", "api.")}/api/v1/sms/webhook`;
const APK_DOWNLOAD_URL = `${window.location.origin.replace("admin.", "api.")}/api/v1/sms-receiver.apk`;

function CopyBtn({ text }: { text: string }) {
  const [copied, setCopied] = useState(false);
  const copy = () => {
    void navigator.clipboard.writeText(text).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    });
  };
  return (
    <button
      onClick={copy}
      className="ml-2 inline-flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground transition-colors"
    >
      {copied ? <Check className="h-3.5 w-3.5 text-green-500" /> : <Copy className="h-3.5 w-3.5" />}
      {copied ? "복사됨" : "복사"}
    </button>
  );
}

function CodeBlock({ children }: { children: string }) {
  return (
    <div className="flex items-center justify-between bg-muted/60 rounded-md px-3 py-2 font-mono text-sm break-all">
      <span className="text-foreground">{children}</span>
      <CopyBtn text={children} />
    </div>
  );
}

interface OutageSpan {
  start: Date;
  end: Date | null;
  durationMs: number;
}

interface ProbeSummary {
  totalChecks: number;
  okChecks: number;
  uptimePct: number;
  outages: OutageSpan[];
  longestOutageMs: number;
  msSinceLastFailure: number | null;
}

function computeProbeSummary(history: SmsProbeResult[]): ProbeSummary {
  if (history.length === 0) {
    return { totalChecks: 0, okChecks: 0, uptimePct: 100, outages: [], longestOutageMs: 0, msSinceLastFailure: null };
  }

  const sorted = [...history].sort(
    (a, b) => new Date(a.checkedAt).getTime() - new Date(b.checkedAt).getTime()
  );

  const okChecks = sorted.filter((r) => r.ok).length;
  const uptimePct = Math.round((okChecks / sorted.length) * 1000) / 10;

  const outages: OutageSpan[] = [];
  let outageStart: Date | null = null;
  let lastFailTime: number | null = null;

  for (const r of sorted) {
    const t = new Date(r.checkedAt).getTime();
    if (!r.ok) {
      lastFailTime = t;
      if (!outageStart) outageStart = new Date(r.checkedAt);
    } else {
      if (outageStart) {
        const end = new Date(r.checkedAt);
        outages.push({ start: outageStart, end, durationMs: end.getTime() - outageStart.getTime() });
        outageStart = null;
      }
    }
  }
  if (outageStart) {
    outages.push({ start: outageStart, end: null, durationMs: Date.now() - outageStart.getTime() });
  }

  const longestOutageMs = outages.reduce((max, o) => Math.max(max, o.durationMs), 0);
  const msSinceLastFailure = lastFailTime != null ? Date.now() - lastFailTime : null;

  return { totalChecks: sorted.length, okChecks, uptimePct, outages, longestOutageMs, msSinceLastFailure };
}

function formatDurationMs(ms: number): string {
  if (ms < 60_000) return `${Math.round(ms / 1000)}초`;
  const mins = Math.floor(ms / 60_000);
  if (mins < 60) return `${mins}분`;
  const hours = Math.floor(mins / 60);
  const remMins = mins % 60;
  if (hours < 24) return remMins > 0 ? `${hours}시간 ${remMins}분` : `${hours}시간`;
  const days = Math.floor(hours / 24);
  const remHours = hours % 24;
  return remHours > 0 ? `${days}일 ${remHours}시간` : `${days}일`;
}

// ---------------------------------------------------------------------------
// RCS 발송 큐 패널
// ---------------------------------------------------------------------------
type DailyCount = { date: string; total: number; sent: number; failed: number; pending: number; by_status: Record<string, number> };
type SendJob = { id: string; recipient: string; status: string; sendType: string | null; priority: string; source: string | null; retryCount: number; createdAt: string; sentAt: string | null; errorMessage: string | null; requestId: string | null };
type WsDevice = { deviceId: string; label: string; connectedAt: string; lastPongAt: string };

function statusBadge(s: string) {
  const map: Record<string, string> = {
    sent: "bg-green-500/10 text-green-600",
    confirmed: "bg-green-500/10 text-green-600",
    submitted: "bg-blue-500/10 text-blue-600",
    failed: "bg-red-500/10 text-red-600",
    claimed: "bg-amber-500/10 text-amber-600",
    queued: "bg-muted text-muted-foreground",
    pushed: "bg-purple-500/10 text-purple-600",
    sending: "bg-amber-500/10 text-amber-600",
  };
  return <span className={`text-[10px] rounded px-1.5 py-0.5 font-medium ${map[s] ?? "bg-muted text-muted-foreground"}`}>{s}</span>;
}

function SmsSendQueuePanel() {
  const [daily, setDaily] = useState<DailyCount | null>(null);
  const [jobs, setJobs] = useState<SendJob[] | null>(null);
  const [wsDevices, setWsDevices] = useState<WsDevice[] | null>(null);
  const [loading, setLoading] = useState(false);
  const [sending, setSending] = useState(false);
  const [sendResult, setSendResult] = useState<string | null>(null);
  const [form, setForm] = useState({ recipient: "", message: "", priority: "normal" });
  const [statusFilter, setStatusFilter] = useState("");
  const [showSendForm, setShowSendForm] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const [d, j, w] = await Promise.all([
        api.smsSendDailyCount().catch(() => null),
        api.smsSendJobs(statusFilter || undefined, 30).catch(() => null),
        api.smsWsDevices().catch(() => null),
      ]);
      if (d) setDaily(d);
      if (j) setJobs(j.jobs);
      if (w) setWsDevices(w.devices);
    } finally {
      setLoading(false);
    }
  }, [statusFilter]);

  useEffect(() => {
    void load();
    const t = setInterval(() => { void load(); }, 15_000);
    return () => clearInterval(t);
  }, [load]);

  const queueJob = async () => {
    if (!form.recipient.trim() || !form.message.trim()) return;
    setSending(true);
    setSendResult(null);
    try {
      const r = await api.smsSendQueue({ recipient: form.recipient.trim(), message: form.message.trim(), priority: form.priority });
      setSendResult(`✅ ${r.status} — Job ID: ${r.job_id.slice(0, 8)}…`);
      setForm({ recipient: "", message: "", priority: "normal" });
      void load();
    } catch (e) {
      setSendResult(`❌ ${e instanceof Error ? e.message : "실패"}`);
    } finally {
      setSending(false);
    }
  };

  return (
    <div className="rounded-lg border p-5 space-y-5">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2 font-medium">
          <Send className="h-4 w-4 text-primary" />
          RCS 발송 큐
        </div>
        <button
          onClick={() => { void load(); }}
          disabled={loading}
          className="p-1.5 rounded-md hover:bg-muted text-muted-foreground disabled:opacity-40 transition-colors"
          title="새로고침"
        >
          <RefreshCw className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`} />
        </button>
      </div>

      {/* 오늘 발송 통계 */}
      {daily && (
        <div className="grid grid-cols-2 gap-x-6 gap-y-2 sm:grid-cols-4 rounded-md border bg-muted/30 px-4 py-3">
          <div>
            <p className="text-[11px] text-muted-foreground mb-0.5">오늘 전체</p>
            <p className="text-lg font-semibold tabular-nums">{daily.total}</p>
          </div>
          <div>
            <p className="text-[11px] text-muted-foreground mb-0.5">발송 완료</p>
            <p className="text-lg font-semibold tabular-nums text-green-600">{daily.sent}</p>
          </div>
          <div>
            <p className="text-[11px] text-muted-foreground mb-0.5">실패</p>
            <p className={`text-lg font-semibold tabular-nums ${daily.failed > 0 ? "text-red-600" : "text-muted-foreground"}`}>{daily.failed}</p>
          </div>
          <div>
            <p className="text-[11px] text-muted-foreground mb-0.5">대기 중</p>
            <p className={`text-lg font-semibold tabular-nums ${daily.pending > 0 ? "text-amber-600" : "text-muted-foreground"}`}>{daily.pending}</p>
          </div>
        </div>
      )}

      {/* WebSocket 연결 기기 */}
      <div>
        <p className="text-xs font-medium text-muted-foreground mb-2 flex items-center gap-1.5">
          <Activity className="h-3.5 w-3.5" />
          실시간 연결 기기 (WebSocket)
        </p>
        {wsDevices === null ? (
          <p className="text-xs text-muted-foreground">로딩 중…</p>
        ) : wsDevices.length === 0 ? (
          <p className="text-xs text-muted-foreground">현재 연결된 발송 기기 없음</p>
        ) : (
          <ul className="space-y-1">
            {wsDevices.map((d) => (
              <li key={d.deviceId} className="flex items-center gap-2 text-xs rounded-md border px-2.5 py-1.5">
                <span className="inline-block h-2 w-2 rounded-full bg-green-500 shrink-0" />
                <span className="font-medium">{d.label}</span>
                <span className="text-muted-foreground">({d.deviceId.slice(0, 8)}…)</span>
                <span className="text-muted-foreground ml-auto">마지막 pong: {new Date(d.lastPongAt).toLocaleTimeString()}</span>
              </li>
            ))}
          </ul>
        )}
      </div>

      {/* 발송 폼 */}
      <div>
        <button
          onClick={() => setShowSendForm((v) => !v)}
          className="text-xs font-medium text-primary hover:underline flex items-center gap-1"
        >
          <Plus className="h-3.5 w-3.5" />
          {showSendForm ? "발송 폼 닫기" : "발송 작업 등록 (테스트)"}
        </button>
        {showSendForm && (
          <div className="mt-3 space-y-2 rounded-md border p-3">
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              <div>
                <label className="text-[11px] text-muted-foreground">수신번호</label>
                <input
                  className="block w-full mt-0.5 rounded-md border px-2 py-1 text-xs font-mono"
                  placeholder="01012345678"
                  value={form.recipient}
                  onChange={(e) => setForm((f) => ({ ...f, recipient: e.target.value }))}
                />
              </div>
              <div>
                <label className="text-[11px] text-muted-foreground">우선순위</label>
                <select
                  className="block w-full mt-0.5 rounded-md border px-2 py-1 text-xs"
                  value={form.priority}
                  onChange={(e) => setForm((f) => ({ ...f, priority: e.target.value }))}
                >
                  <option value="high">high</option>
                  <option value="normal">normal</option>
                  <option value="low">low</option>
                </select>
              </div>
            </div>
            <div>
              <label className="text-[11px] text-muted-foreground">메시지</label>
              <textarea
                className="block w-full mt-0.5 rounded-md border px-2 py-1 text-xs"
                rows={2}
                placeholder="발송할 메시지 내용"
                value={form.message}
                onChange={(e) => setForm((f) => ({ ...f, message: e.target.value }))}
              />
            </div>
            <button
              onClick={() => { void queueJob(); }}
              disabled={sending || !form.recipient || !form.message}
              className="px-3 py-1.5 rounded-md bg-primary text-primary-foreground text-xs font-medium disabled:opacity-40 transition-opacity"
            >
              {sending ? "등록 중…" : "발송 큐에 추가"}
            </button>
            {sendResult && <p className="text-xs mt-1">{sendResult}</p>}
          </div>
        )}
      </div>

      {/* Job 목록 */}
      <div>
        <div className="flex items-center gap-2 mb-2">
          <p className="text-xs font-medium text-muted-foreground flex items-center gap-1.5">
            <BarChart3 className="h-3.5 w-3.5" />
            최근 발송 작업
          </p>
          <select
            className="ml-auto text-xs rounded-md border px-1.5 py-0.5"
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value)}
          >
            <option value="">전체</option>
            <option value="queued">queued</option>
            <option value="sent">sent</option>
            <option value="failed">failed</option>
            <option value="claimed">claimed</option>
          </select>
        </div>
        {jobs === null ? (
          <p className="text-xs text-muted-foreground">로딩 중…</p>
        ) : jobs.length === 0 ? (
          <p className="text-xs text-muted-foreground">발송 작업 없음</p>
        ) : (
          <ul className="space-y-1.5">
            {jobs.slice(0, 20).map((j) => (
              <li key={j.id} className="flex items-center gap-2 text-xs rounded-md border px-2.5 py-1.5">
                {statusBadge(j.status)}
                <span className="font-mono text-muted-foreground shrink-0">{j.recipient.slice(0, 4)}****</span>
                <span className="text-muted-foreground truncate">{j.errorMessage ?? j.requestId ?? "—"}</span>
                <span className="ml-auto text-muted-foreground shrink-0 tabular-nums">
                  {new Date(j.createdAt).toLocaleTimeString()}
                </span>
                {j.sendType && <span className="text-[10px] text-muted-foreground shrink-0">[{j.sendType}]</span>}
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}

function ProbeOutageSummary({ history }: { history: SmsProbeResult[] }) {
  const s = computeProbeSummary(history);

  if (s.totalChecks === 0) return null;

  const allGood = s.outages.length === 0;

  return (
    <div className="rounded-md border bg-muted/30 px-4 py-3 space-y-3">
      <div className="flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
        <TrendingUp className="h-3.5 w-3.5" />
        최근 {s.totalChecks}회 점검 요약
      </div>
      <div className="grid grid-cols-2 gap-x-6 gap-y-2 sm:grid-cols-4">
        <div>
          <p className="text-[11px] text-muted-foreground mb-0.5">업타임</p>
          <p className={`text-lg font-semibold tabular-nums leading-none ${s.uptimePct >= 99 ? "text-green-600" : s.uptimePct >= 95 ? "text-amber-600" : "text-red-600"}`}>
            {s.uptimePct % 1 === 0 ? s.uptimePct.toFixed(0) : s.uptimePct.toFixed(1)}%
          </p>
        </div>
        <div>
          <p className="text-[11px] text-muted-foreground mb-0.5">장애 횟수</p>
          <p className={`text-lg font-semibold tabular-nums leading-none ${s.outages.length === 0 ? "text-green-600" : "text-red-600"}`}>
            {s.outages.length}건
          </p>
        </div>
        <div>
          <p className="text-[11px] text-muted-foreground mb-0.5">최장 장애</p>
          <p className={`text-lg font-semibold leading-none ${s.longestOutageMs === 0 ? "text-muted-foreground" : "text-red-600"}`}>
            {s.longestOutageMs === 0 ? "—" : formatDurationMs(s.longestOutageMs)}
          </p>
        </div>
        <div>
          <p className="text-[11px] text-muted-foreground mb-0.5">마지막 실패</p>
          <p className={`text-lg font-semibold leading-none ${s.msSinceLastFailure == null ? "text-muted-foreground" : "text-amber-600"}`}>
            {s.msSinceLastFailure == null ? "없음" : formatDurationMs(s.msSinceLastFailure) + " 전"}
          </p>
        </div>
      </div>
      {allGood ? (
        <p className="text-[11px] text-green-600">✓ 이 기간 내 장애 없음</p>
      ) : (
        <div className="space-y-1">
          {s.outages.map((o, i) => (
            <div key={i} className="flex items-center gap-2 text-[11px] text-muted-foreground">
              <span className="inline-block h-1.5 w-1.5 rounded-full bg-red-500 shrink-0" />
              <span>
                {o.start.toLocaleString()} →{" "}
                {o.end ? o.end.toLocaleString() : <span className="text-red-600 font-medium">진행 중</span>}
              </span>
              <span className="text-red-600 font-medium">({formatDurationMs(o.durationMs)})</span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

function ProbeHistoryTimeline({ history }: { history: SmsProbeResult[] }) {
  if (history.length === 0) {
    return (
      <p className="text-xs text-muted-foreground">아직 기록된 점검 이력이 없습니다.</p>
    );
  }
  return (
    <ul className="space-y-1.5">
      {history.map((r) => (
        <li
          key={r.id}
          className="flex items-center gap-2 text-xs rounded-md border px-2.5 py-1.5"
        >
          <span
            className={`inline-block h-2 w-2 rounded-full shrink-0 ${
              r.ok ? "bg-green-500" : "bg-red-500"
            }`}
            title={r.ok ? "정상" : "실패"}
          />
          <span
            className={`font-medium shrink-0 w-9 ${
              r.ok ? "text-green-600" : "text-red-600"
            }`}
          >
            {r.ok ? "정상" : "실패"}
          </span>
          <span className="text-muted-foreground shrink-0 tabular-nums">
            {new Date(r.checkedAt).toLocaleString()}
          </span>
          {r.latencyMs != null && (
            <span className="text-muted-foreground shrink-0 tabular-nums">
              {r.latencyMs}ms
            </span>
          )}
          <span className="text-muted-foreground truncate" title={r.detail}>
            {r.detail}
          </span>
        </li>
      ))}
    </ul>
  );
}

function ProbeStatusCard() {
  const [status, setStatus] = useState<SmsProbeStatus | null>(null);
  const [history, setHistory] = useState<SmsProbeResult[] | null>(null);
  const [showHistory, setShowHistory] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  const load = useCallback(() => {
    setLoading(true);
    Promise.all([api.smsProbe(), api.smsProbeHistory(50)])
      .then(([s, h]) => {
        setStatus(s);
        setHistory(h);
        setError(null);
      })
      .catch((e) => setError(e instanceof Error ? e.message : "프로브 상태를 불러오지 못했습니다"))
      .finally(() => setLoading(false));
  }, []);

  useEffect(() => {
    load();
    const t = setInterval(load, 60_000);
    return () => clearInterval(t);
  }, [load]);

  const latest = status?.latest ?? null;
  const ok = latest?.ok ?? false;

  return (
    <div className="rounded-lg border p-5 space-y-4">
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-2 font-medium">
          <Activity className="h-4 w-4 text-primary" />
          전달 경로 헬스체크
        </div>
        <button
          onClick={load}
          disabled={loading}
          className="inline-flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground disabled:opacity-50"
        >
          <RefreshCw className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`} />
          새로고침
        </button>
      </div>
      <p className="text-sm text-muted-foreground">
        운영 webhook에 주기적으로 서명 요청을 보내 SMS 전달 경로가 살아있는지 자동으로 점검합니다.
        실패가 감지되면 운영자에게 알림 메일이 발송됩니다.
      </p>

      {error && (
        <div className="rounded-md border border-red-500/30 bg-red-500/5 px-3 py-2 text-xs text-red-500">
          {error}
        </div>
      )}

      {status && !status.configured && (
        <div className="rounded-md border border-amber-500/30 bg-amber-500/5 px-3 py-2 flex items-start gap-2">
          <AlertTriangle className="h-4 w-4 text-amber-500 mt-0.5 shrink-0" />
          <p className="text-xs text-muted-foreground">
            헬스체크가 <strong className="text-foreground">비활성</strong> 상태입니다.
            점검 전용 기기를 등록한 뒤, 그 기기의 UUID와 secret을{" "}
            <code className="font-mono">PROD_DEVICE_ID</code> /{" "}
            <code className="font-mono">PROD_DEVICE_SECRET</code> 환경변수로 설정하세요.
            알림 수신 메일은 <code className="font-mono">ALERT_EMAIL</code> 로 지정합니다.
          </p>
        </div>
      )}

      {status?.configured && (
        <>
          <div
            className={`flex items-center justify-between rounded-md border px-4 py-3 ${
              ok
                ? "border-green-500/30 bg-green-500/5"
                : "border-red-500/30 bg-red-500/5"
            }`}
          >
            <div className="flex items-center gap-2">
              {ok ? (
                <CheckCircle2 className="h-5 w-5 text-green-500" />
              ) : (
                <AlertTriangle className="h-5 w-5 text-red-500" />
              )}
              <span className={`font-semibold ${ok ? "text-green-600" : "text-red-600"}`}>
                {latest ? (ok ? "정상" : "실패") : "점검 결과 없음"}
              </span>
            </div>
            {latest?.latencyMs != null && (
              <span className="text-xs text-muted-foreground">{latest.latencyMs}ms</span>
            )}
          </div>

          <div className="space-y-1 text-xs text-muted-foreground">
            <div>
              마지막 점검:{" "}
              <span className="text-foreground">
                {latest ? new Date(latest.checkedAt).toLocaleString() : "아직 실행되지 않음"}
              </span>
            </div>
            {latest && <div className="break-words">상세: {latest.detail}</div>}
            {!status.alertEmailConfigured && (
              <div className="text-amber-500">
                ⚠ ALERT_EMAIL 미설정 — 실패해도 알림 메일이 발송되지 않습니다.
              </div>
            )}
          </div>

          {history && history.length > 0 && (
            <ProbeOutageSummary history={history} />
          )}

          <div className="pt-1 border-t">
            <button
              onClick={() => setShowHistory((v) => !v)}
              className="inline-flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground"
            >
              <Activity className="h-3.5 w-3.5" />
              최근 점검 이력 {showHistory ? "숨기기" : `보기${history ? ` (${history.length})` : ""}`}
            </button>
            {showHistory && (
              <div className="mt-3 max-h-72 overflow-y-auto">
                {history ? (
                  <ProbeHistoryTimeline history={history} />
                ) : (
                  <p className="text-xs text-muted-foreground">불러오는 중...</p>
                )}
              </div>
            )}
          </div>
        </>
      )}
    </div>
  );
}

function formatRelative(minutes: number | null): string {
  if (minutes == null) return "없음";
  if (minutes < 1) return "방금 전";
  if (minutes < 60) return `${minutes}분 전`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}시간 ${minutes % 60}분 전`;
  const days = Math.floor(hours / 24);
  return `${days}일 ${hours % 24}시간 전`;
}

/**
 * 기기 상태 분류:
 *  - revoked  : 폐기됨
 *  - never    : 한 번도 연결된 적 없음 (하트비트·SMS 모두 없음)
 *  - dead     : 하트비트 침묵 → 기기/앱이 오프라인으로 추정
 *  - idle     : 최근 하트비트 있음 + SMS 전달 없음 → 앱 살아있으나 SMS 미수신 (정상)
 *  - healthy  : 최근 하트비트 있음 + SMS 전달도 최근 → 완전 정상
 */
type DeviceHealth = "revoked" | "never" | "dead" | "idle" | "healthy";

function deviceHealth(d: SmsDevice): DeviceHealth {
  if (d.revoked) return "revoked";
  if (d.stale) return "dead";
  if (!d.heartbeatAvailable && d.lastUsedAt == null) return "never";
  if (d.heartbeatAvailable && d.minutesSinceLastUse == null) return "idle";
  if (d.heartbeatAvailable && d.minutesSinceLastUse != null && d.minutesSinceLastUse > d.staleThresholdMinutes) return "idle";
  return "healthy";
}

function HealthBadge({ health }: { health: DeviceHealth }) {
  switch (health) {
    case "revoked":
      return (
        <span className="text-[11px] rounded bg-red-500/10 text-red-500 px-1.5 py-0.5">폐기됨</span>
      );
    case "dead":
      return (
        <span className="inline-flex items-center gap-1 text-[11px] rounded bg-amber-500/10 text-amber-600 px-1.5 py-0.5">
          <AlertTriangle className="h-3 w-3" />
          응답 없음
        </span>
      );
    case "never":
      return (
        <span className="text-[11px] rounded bg-muted text-muted-foreground px-1.5 py-0.5">
          연결 이력 없음
        </span>
      );
    case "idle":
      return (
        <span className="inline-flex items-center gap-1 text-[11px] rounded bg-blue-500/10 text-blue-600 px-1.5 py-0.5">
          <CheckCircle2 className="h-3 w-3" />
          활성 (SMS 없음)
        </span>
      );
    case "healthy":
      return (
        <span className="inline-flex items-center gap-1 text-[11px] rounded bg-green-500/10 text-green-600 px-1.5 py-0.5">
          <CheckCircle2 className="h-3 w-3" />
          정상
        </span>
      );
  }
}

function SmsDeviceManager() {
  const [devices, setDevices] = useState<SmsDevice[] | null>(null);
  const [label, setLabel] = useState("");
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [newSecret, setNewSecret] = useState<SmsDeviceCreated | null>(null);

  const load = useCallback(() => {
    api
      .smsDevices()
      .then(setDevices)
      .catch((e) => setError(e instanceof Error ? e.message : "기기 목록을 불러오지 못했습니다"));
  }, []);

  useEffect(() => {
    load();
    const t = setInterval(load, 60_000);
    return () => clearInterval(t);
  }, [load]);

  const activeDevices = devices?.filter((d) => !d.revoked) ?? [];
  const deadCount = activeDevices.filter((d) => deviceHealth(d) === "dead").length;
  const thresholdMin = devices?.[0]?.staleThresholdMinutes ?? 60;

  const create = () => {
    const trimmed = label.trim();
    if (!trimmed) return;
    setCreating(true);
    setError(null);
    api
      .createSmsDevice(trimmed)
      .then((d) => {
        setNewSecret(d);
        setLabel("");
        load();
      })
      .catch((e) => setError(e instanceof Error ? e.message : "기기 등록에 실패했습니다"))
      .finally(() => setCreating(false));
  };

  const revoke = (id: string) => {
    if (!window.confirm("이 기기 자격증명을 폐기하시겠습니까? 해당 secret으로 온 웹훅은 즉시 거부됩니다.")) {
      return;
    }
    setError(null);
    api
      .revokeSmsDevice(id)
      .then(() => load())
      .catch((e) => setError(e instanceof Error ? e.message : "폐기에 실패했습니다"));
  };

  return (
    <div className="rounded-lg border p-5 space-y-4">
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-2 font-medium">
          <KeyRound className="h-4 w-4 text-primary" />
          기기 자격증명 (per-device secret)
        </div>
        <button
          onClick={load}
          className="inline-flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground"
        >
          <RefreshCw className="h-3.5 w-3.5" />
          새로고침
        </button>
      </div>
      <p className="text-sm text-muted-foreground">
        기기를 등록하면 고유 secret이 발급됩니다. 이 값을 해당 기기 앱의 시크릿 키 칸에 입력하세요.
        secret은 <strong className="text-foreground">발급 시 1회만</strong> 표시됩니다.
      </p>

      {devices !== null && activeDevices.length > 0 && (
        deadCount > 0 ? (
          <div className="rounded-md border border-amber-500/30 bg-amber-500/5 px-3 py-2 flex items-start gap-2">
            <AlertTriangle className="h-4 w-4 text-amber-500 mt-0.5 shrink-0" />
            <p className="text-xs text-muted-foreground">
              활성 기기 {activeDevices.length}대 중{" "}
              <strong className="text-amber-600">{deadCount}대</strong>가 최근{" "}
              {thresholdMin}분간 하트비트가 없습니다. 해당 기기의 전원·신호·앱 상태를 확인하세요.
            </p>
          </div>
        ) : (
          <div className="rounded-md border border-green-500/30 bg-green-500/5 px-3 py-2 flex items-start gap-2">
            <CheckCircle2 className="h-4 w-4 text-green-500 mt-0.5 shrink-0" />
            <p className="text-xs text-muted-foreground">
              활성 기기 {activeDevices.length}대가 모두 응답 중입니다.
            </p>
          </div>
        )
      )}

      {error && (
        <div className="rounded-md border border-red-500/30 bg-red-500/5 px-3 py-2 text-xs text-red-500">
          {error}
        </div>
      )}

      {newSecret && (
        <div className="rounded-md border border-green-500/40 bg-green-500/5 px-3 py-3 space-y-3">
          <p className="text-xs font-medium text-foreground">
            "{newSecret.label}" 등록됨 — 아래 값을 지금 복사해두세요 (secret은 다시 표시되지 않습니다):
          </p>
          <div className="space-y-1.5">
            <p className="text-[11px] text-muted-foreground font-medium">기기 UUID <span className="font-mono text-foreground">(PROD_DEVICE_ID)</span></p>
            <CodeBlock>{newSecret.id}</CodeBlock>
          </div>
          <div className="space-y-1.5">
            <p className="text-[11px] text-muted-foreground font-medium">기기 Secret <span className="font-mono text-foreground">(PROD_DEVICE_SECRET)</span> — 지금만 표시</p>
            <CodeBlock>{newSecret.secret}</CodeBlock>
          </div>
          <button
            onClick={() => setNewSecret(null)}
            className="text-xs text-muted-foreground hover:text-foreground"
          >
            확인했습니다 (숨기기)
          </button>
        </div>
      )}

      <div className="flex items-center gap-2">
        <input
          value={label}
          onChange={(e) => setLabel(e.target.value)}
          onKeyDown={(e) => e.key === "Enter" && create()}
          placeholder="기기 이름 (예: 사무실 갤럭시 A52)"
          maxLength={100}
          className="flex-1 rounded-md border bg-background px-3 py-2 text-sm"
        />
        <button
          onClick={create}
          disabled={creating || !label.trim()}
          className="inline-flex items-center gap-1.5 rounded-md bg-primary text-primary-foreground px-3 py-2 text-sm font-medium hover:bg-primary/90 transition-colors disabled:opacity-50"
        >
          <Plus className="h-4 w-4" />
          {creating ? "등록 중..." : "기기 등록"}
        </button>
      </div>

      <div className="space-y-2">
        {devices === null ? (
          <p className="text-xs text-muted-foreground">불러오는 중...</p>
        ) : devices.length === 0 ? (
          <p className="text-xs text-muted-foreground">등록된 기기가 없습니다.</p>
        ) : (
          devices.map((d) => {
            const health = deviceHealth(d);
            return (
              <div
                key={d.id}
                className={`flex items-center justify-between rounded-md border px-3 py-2 text-sm ${
                  d.revoked
                    ? "opacity-50"
                    : health === "dead"
                      ? "border-amber-500/40"
                      : ""
                }`}
              >
                <div className="min-w-0">
                  <div className="flex items-center gap-2">
                    <span className="font-medium truncate">{d.label}</span>
                    <HealthBadge health={health} />
                  </div>
                  <div className="flex items-center gap-1 text-[11px] text-muted-foreground font-mono">
                    <span className="truncate">{d.id}</span>
                    <CopyBtn text={d.id} />
                  </div>
                  <div className="text-[11px] text-muted-foreground">
                    하트비트:{" "}
                    {d.lastSeenAt ? (
                      <span title={new Date(d.lastSeenAt).toLocaleString()}>
                        {formatRelative(d.minutesSinceLastSeen)}
                      </span>
                    ) : (
                      <span className="text-muted-foreground/60">없음 (구버전 앱)</span>
                    )}
                  </div>
                  <div className="text-[11px] text-muted-foreground">
                    마지막 전달:{" "}
                    {d.lastUsedAt ? (
                      <span title={new Date(d.lastUsedAt).toLocaleString()}>
                        {formatRelative(d.minutesSinceLastUse)}
                      </span>
                    ) : (
                      "없음"
                    )}
                  </div>
                </div>
                {!d.revoked && (
                  <button
                    onClick={() => revoke(d.id)}
                    className="inline-flex items-center gap-1 text-xs text-red-500 hover:text-red-600 shrink-0 ml-3"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                    폐기
                  </button>
                )}
              </div>
            );
          })
        )}
      </div>
    </div>
  );
}

export default function SmsReceiverPage() {
  const [serverInfo, setServerInfo] = useState<ServerInfo | null>(null);
  const [serverIpLoading, setServerIpLoading] = useState(true);

  const fetchServerIp = useCallback(() => {
    setServerIpLoading(true);
    api.serverInfo()
      .then(setServerInfo)
      .catch(() => setServerInfo({ ip: null }))
      .finally(() => setServerIpLoading(false));
  }, []);

  useEffect(() => { fetchServerIp(); }, [fetchServerIp]);

  return (
    <AdminLayout>
      <div className="p-6 max-w-3xl mx-auto space-y-6">
        <div className="flex items-start justify-between gap-4">
          <div>
            <h1 className="text-xl font-semibold">SMS Receiver APK</h1>
            <p className="text-sm text-muted-foreground mt-1">
              Android 기기에 설치해 수신 SMS를 자동으로 서버 웹훅으로 전달하는 앱입니다.
              앱이 백그라운드 상태에서도 계속 동작합니다.
            </p>
          </div>

          {/* 운영 서버 공인 IP */}
          <div className="bg-card border border-border rounded-xl px-4 py-3 flex items-center gap-3 min-w-[210px] flex-shrink-0">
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

        {/* 전달 경로 헬스체크 */}
        <ProbeStatusCard />

        {/* RCS 발송 큐 */}
        <SmsSendQueuePanel />

        {/* 다운로드 */}
        <div className="rounded-lg border p-5 space-y-4">
          <div className="flex items-center gap-2 font-medium">
            <Smartphone className="h-4 w-4 text-primary" />
            APK 다운로드
          </div>
          <p className="text-sm text-muted-foreground">
            아래 버튼으로 APK를 다운로드하거나, 직접 링크를 Android 기기에서 열어 설치하세요.
            (빌드가 없으면 404가 반환됩니다 — 아래 빌드 안내를 참고하세요.)
          </p>
          <div className="flex flex-col gap-3">
            <a
              href={APK_DOWNLOAD_URL}
              download="sms-receiver.apk"
              className="inline-flex items-center gap-2 self-start bg-primary text-primary-foreground rounded-md px-4 py-2 text-sm font-medium hover:bg-primary/90 transition-colors"
            >
              <Download className="h-4 w-4" />
              sms-receiver.apk 다운로드
            </a>
            <div className="text-xs text-muted-foreground">
              직접 링크:
              <span className="ml-1 font-mono break-all">{APK_DOWNLOAD_URL}</span>
              <CopyBtn text={APK_DOWNLOAD_URL} />
            </div>
          </div>
        </div>

        {/* 앱 설정값 */}
        <div className="rounded-lg border p-5 space-y-4">
          <div className="flex items-center gap-2 font-medium">
            <Wifi className="h-4 w-4 text-primary" />
            앱 내 웹훅 설정값
          </div>
          <p className="text-sm text-muted-foreground">
            APK 설치 후 설정 탭에 아래 값을 입력하세요.
          </p>
          <div className="space-y-3">
            <div>
              <p className="text-xs font-medium text-muted-foreground mb-1">웹훅 URL (운영)</p>
              <CodeBlock>{PROD_WEBHOOK_URL}</CodeBlock>
            </div>
            <div>
              <p className="text-xs font-medium text-muted-foreground mb-1">웹훅 URL (개발 환경)</p>
              <CodeBlock>{DEV_WEBHOOK_URL}</CodeBlock>
            </div>
            <div className="rounded-md border border-amber-500/30 bg-amber-500/5 px-3 py-2 flex items-start gap-2">
              <Shield className="h-4 w-4 text-amber-500 mt-0.5 shrink-0" />
              <p className="text-xs text-muted-foreground">
                <strong className="text-foreground">앱 시크릿 키</strong>는 더 이상 전역 환경변수가 아닙니다.
                아래 <strong className="text-foreground">기기 자격증명</strong> 섹션에서 기기를 등록하면
                고유한 secret이 발급됩니다. 그 값을 해당 기기 앱의 시크릿 키 칸에 입력하세요.
                (발급 시 1회만 표시되며, 기기를 폐기하면 그 secret으로 온 웹훅은 즉시 거부됩니다.)
              </p>
            </div>
          </div>
        </div>

        {/* 기기 자격증명 */}
        <SmsDeviceManager />

        {/* 동작 흐름 */}
        <div className="rounded-lg border p-5 space-y-3">
          <div className="flex items-center gap-2 font-medium">
            <Smartphone className="h-4 w-4 text-primary" />
            동작 흐름
          </div>
          <ol className="space-y-2 text-sm">
            {[
              "서버에서 SMS 인증 요청 생성 → OTP 발급",
              "인증 대상자가 지정 번호로 OTP SMS 발송",
              "이 앱(Android)이 수신 SMS를 감지",
              "앱이 HMAC-SHA256 서명과 함께 서버 웹훅으로 자동 전달",
              "서버가 OTP 매칭 → 세션 verified 처리",
            ].map((step, i) => (
              <li key={i} className="flex items-start gap-3">
                <span className="flex-shrink-0 w-5 h-5 rounded-full bg-primary text-primary-foreground flex items-center justify-center text-[11px] font-bold mt-0.5">
                  {i + 1}
                </span>
                <span className="text-muted-foreground">{step}</span>
              </li>
            ))}
          </ol>
          <div className="rounded-md bg-muted/40 px-3 py-2 text-xs text-muted-foreground">
            앱이 백그라운드 또는 완전히 종료된 상태에서도 Android OS가{" "}
            <code className="font-mono">SmsBroadcastReceiver</code>를 깨워 웹훅을 전달합니다.
          </div>
        </div>

        {/* EAS 빌드 안내 */}
        <div className="rounded-lg border p-5 space-y-4">
          <div className="flex items-center gap-2 font-medium">
            <Terminal className="h-4 w-4 text-primary" />
            APK 직접 빌드하기 (EAS Build)
          </div>
          <p className="text-sm text-muted-foreground">
            빌드된 APK가 없을 때 아래 절차로 직접 빌드할 수 있습니다. 무료 Expo 계정이 필요합니다.
          </p>
          <ol className="space-y-3 text-sm">
            {[
              {
                label: "EAS CLI 설치",
                cmd: "npm install -g eas-cli",
              },
              {
                label: "Expo 계정 로그인",
                cmd: "eas login",
              },
              {
                label: "프로젝트 디렉토리로 이동",
                cmd: "cd artifacts/sms-receiver",
              },
              {
                label: "EAS 프로젝트 초기화 (최초 1회)",
                cmd: "eas init",
              },
              {
                label: "Android APK 빌드 (preview 프로필)",
                cmd: "eas build --platform android --profile preview",
              },
            ].map(({ label, cmd }, i) => (
              <li key={i} className="space-y-1">
                <p className="text-xs font-medium text-muted-foreground">
                  {i + 1}. {label}
                </p>
                <CodeBlock>{cmd}</CodeBlock>
              </li>
            ))}
          </ol>
          <div className="rounded-md bg-muted/40 px-3 py-2 text-xs text-muted-foreground space-y-1">
            <p>빌드 완료 후 expo.dev 대시보드에서 APK를 다운로드하거나, 아래처럼 파일을 복사하면 이 페이지 다운로드 버튼이 활성화됩니다:</p>
            <CodeBlock>{"cp /path/to/downloaded.apk artifacts/sms-receiver/sms-receiver.apk"}</CodeBlock>
          </div>
        </div>
      </div>
    </AdminLayout>
  );
}
