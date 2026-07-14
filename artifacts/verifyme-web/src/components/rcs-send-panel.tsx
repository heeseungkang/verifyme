/**
 * RCS/SMS 발송 테스트 패널 — daniel@dotname.co.kr 전용
 *
 * smsnow(com.dotnamekorea.smsnow) 앱 대체:
 *   smsnow: WebView + `window.bridge.sendLMS()` + 60초 HTTP 폴링 → SMS 전용, 레거시
 *   이 패널: WebSocket push + AccessibilityService(Samsung Messages) → SMS + RCS 채팅+ 지원
 *
 * 흐름:
 *   1. POST /api/v1/internal/sms/queue  (Bearer JWT) → job 큐 등록 + WebSocket push
 *   2. GET  /api/v1/internal/sms/status (Bearer JWT) → 최근 발송 목록 + 연결 기기 수 (3초 폴링)
 */

import { useState, useEffect, useCallback, useRef } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import {
  Loader2,
  Send,
  Smartphone,
  Wifi,
  WifiOff,
  CheckCircle2,
  XCircle,
  Clock,
  RefreshCw,
  MessageSquare,
} from "lucide-react";

type JobStatus = "queued" | "pushed" | "claimed" | "sent" | "failed" | "submitted" | "confirmed";

interface SendJob {
  id: string;
  recipient: string;
  message: string;
  status: JobStatus;
  sendType: string | null;
  priority: string;
  retryCount: number;
  createdAt: string;
  sentAt: string | null;
  errorMessage: string | null;
}

interface ConnectedDevice {
  deviceId: string;
  label?: string;
  connectedAt?: string;
}

interface StatusResponse {
  jobs: SendJob[];
  devices: ConnectedDevice[];
  connected: number;
}

function getToken(): string | null {
  return localStorage.getItem("verifyme_token");
}

async function apiFetch<T>(path: string, options?: RequestInit): Promise<T> {
  const token = getToken();
  const res = await fetch(path, {
    ...options,
    headers: {
      ...(options?.headers ?? {}),
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      "Content-Type": "application/json",
    },
  });
  const data = (await res.json()) as T & { error?: string };
  if (!res.ok) throw new Error((data as { error?: string }).error ?? `HTTP ${res.status}`);
  return data;
}

function formatPhone(raw: string): string {
  const digits = raw.replace(/\D/g, "");
  if (digits.length === 11) return `${digits.slice(0, 3)}-${digits.slice(3, 7)}-${digits.slice(7)}`;
  if (digits.length === 10) return `${digits.slice(0, 3)}-${digits.slice(3, 6)}-${digits.slice(6)}`;
  return raw;
}

function StatusBadge({ status }: { status: JobStatus }) {
  const map: Record<JobStatus, { label: string; variant: "default" | "secondary" | "destructive" | "outline"; icon: React.ReactNode }> = {
    queued:    { label: "대기중",   variant: "outline",     icon: <Clock className="h-3 w-3" /> },
    pushed:    { label: "푸시됨",   variant: "secondary",   icon: <Send className="h-3 w-3" /> },
    claimed:   { label: "처리중",   variant: "secondary",   icon: <Loader2 className="h-3 w-3 animate-spin" /> },
    submitted: { label: "제출됨",   variant: "secondary",   icon: <Clock className="h-3 w-3" /> },
    sent:      { label: "발송완료", variant: "default",     icon: <CheckCircle2 className="h-3 w-3" /> },
    confirmed: { label: "확인됨",   variant: "default",     icon: <CheckCircle2 className="h-3 w-3" /> },
    failed:    { label: "실패",     variant: "destructive", icon: <XCircle className="h-3 w-3" /> },
  };
  const { label, variant, icon } = map[status] ?? map.queued;
  return (
    <Badge variant={variant} className="flex items-center gap-1 text-xs whitespace-nowrap">
      {icon}{label}
    </Badge>
  );
}

function SendTypeBadge({ type }: { type: string | null }) {
  if (!type) return null;
  if (type === "rcs") return <Badge variant="outline" className="text-xs border-purple-400 text-purple-600">RCS 채팅+</Badge>;
  if (type === "sms") return <Badge variant="outline" className="text-xs border-blue-400 text-blue-600">SMS</Badge>;
  return <Badge variant="outline" className="text-xs">{type}</Badge>;
}

export function RcsSendPanel() {
  const [recipient, setRecipient] = useState("");
  const [message, setMessage] = useState("");
  const [sending, setSending] = useState(false);
  const [sendResult, setSendResult] = useState<{ ok: boolean; message: string } | null>(null);
  const [status, setStatus] = useState<StatusResponse | null>(null);
  const [statusLoading, setStatusLoading] = useState(true);
  const pollRef = useRef<ReturnType<typeof setInterval> | null>(null);

  const fetchStatus = useCallback(async () => {
    try {
      const data = await apiFetch<StatusResponse>("/api/v1/internal/sms/status");
      setStatus(data);
    } catch {
      // 조용히 무시
    } finally {
      setStatusLoading(false);
    }
  }, []);

  useEffect(() => {
    fetchStatus();
    pollRef.current = setInterval(fetchStatus, 3000);
    return () => {
      if (pollRef.current) clearInterval(pollRef.current);
    };
  }, [fetchStatus]);

  const handleSend = async () => {
    const digits = recipient.replace(/\D/g, "");
    if (digits.length < 9) {
      setSendResult({ ok: false, message: "올바른 수신자 번호를 입력하세요 (최소 9자리)" });
      return;
    }
    if (!message.trim()) {
      setSendResult({ ok: false, message: "메시지 내용을 입력하세요" });
      return;
    }
    setSending(true);
    setSendResult(null);
    try {
      const res = await apiFetch<{ status: string; job_id: string }>("/api/v1/internal/sms/queue", {
        method: "POST",
        body: JSON.stringify({ recipient: digits, message: message.trim(), priority: "high" }),
      });
      setSendResult({ ok: true, message: `발송 큐 등록 완료 (Job ID: ${res.job_id.slice(0, 8)}…)` });
      setMessage("");
      setTimeout(fetchStatus, 500);
    } catch (e: any) {
      setSendResult({ ok: false, message: e.message ?? "발송 실패" });
    } finally {
      setSending(false);
    }
  };

  const connected = status?.connected ?? 0;
  const devices = status?.devices ?? [];
  const jobs = status?.jobs ?? [];

  return (
    <div className="space-y-6">
      {/* 기기 연결 상태 */}
      <Card className={connected > 0 ? "border-green-400/40" : "border-orange-400/40"}>
        <CardHeader className="pb-3">
          <CardTitle className="flex items-center gap-2 text-base">
            {connected > 0
              ? <Wifi className="h-4 w-4 text-green-500" />
              : <WifiOff className="h-4 w-4 text-orange-500" />}
            연결된 기기
            <Badge variant={connected > 0 ? "default" : "outline"} className="ml-auto">
              {connected}대
            </Badge>
          </CardTitle>
          <CardDescription>
            RCS Sender APK가 설치·실행 중인 Android 기기 수입니다.
            {connected === 0 && " 기기가 없으면 발송 큐에 쌓이고 기기 연결 시 자동 처리됩니다."}
          </CardDescription>
        </CardHeader>
        {devices.length > 0 && (
          <CardContent className="pt-0">
            <div className="flex flex-wrap gap-2">
              {devices.map((d) => (
                <div key={d.deviceId} className="flex items-center gap-1.5 text-xs bg-muted rounded-full px-3 py-1">
                  <Smartphone className="h-3 w-3 text-muted-foreground" />
                  <span className="font-medium">{d.label || d.deviceId.slice(0, 8)}</span>
                </div>
              ))}
            </div>
          </CardContent>
        )}
      </Card>

      {/* 발송 폼 */}
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <MessageSquare className="h-5 w-5 text-purple-500" />
            RCS / SMS 발송 테스트
          </CardTitle>
          <CardDescription>
            Samsung Messages(채팅+/RCS) 또는 SMS로 발송합니다.
            smsnow 앱(SMS 전용) 대비 RCS 채팅+ 자동 감지 지원.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="space-y-1.5">
            <label className="text-sm font-medium">수신자 번호</label>
            <Input
              placeholder="01012345678"
              value={recipient}
              onChange={(e) => setRecipient(e.target.value)}
              className="max-w-xs font-mono"
            />
            {recipient.replace(/\D/g, "").length >= 9 && (
              <p className="text-xs text-muted-foreground">{formatPhone(recipient)}</p>
            )}
          </div>

          <div className="space-y-1.5">
            <label className="text-sm font-medium">메시지 내용</label>
            <Textarea
              placeholder="발송할 메시지를 입력하세요 (최대 2000자)"
              value={message}
              onChange={(e) => setMessage(e.target.value)}
              rows={4}
              className="resize-none"
              maxLength={2000}
            />
            <p className="text-xs text-muted-foreground text-right">{message.length} / 2000</p>
          </div>

          {sendResult && (
            <div
              className={`flex items-center gap-2 rounded-md px-3 py-2 text-sm ${
                sendResult.ok
                  ? "bg-green-50 text-green-700 border border-green-200"
                  : "bg-red-50 text-red-700 border border-red-200"
              }`}
            >
              {sendResult.ok
                ? <CheckCircle2 className="h-4 w-4 shrink-0" />
                : <XCircle className="h-4 w-4 shrink-0" />}
              {sendResult.message}
            </div>
          )}

          <div className="flex items-center gap-3">
            <Button
              onClick={handleSend}
              disabled={sending || !recipient.trim() || !message.trim()}
              className="gap-2"
            >
              {sending ? <Loader2 className="h-4 w-4 animate-spin" /> : <Send className="h-4 w-4" />}
              {sending ? "큐 등록 중…" : "발송"}
            </Button>
            <p className="text-xs text-muted-foreground">
              우선순위 <span className="font-medium">high</span>으로 등록 → WebSocket으로 기기에 즉시 push
            </p>
          </div>
        </CardContent>
      </Card>

      {/* 최근 발송 이력 */}
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2 text-base">
            최근 발송 이력
            <Button variant="ghost" size="icon" className="ml-auto h-7 w-7" onClick={fetchStatus}>
              <RefreshCw className="h-3.5 w-3.5" />
            </Button>
          </CardTitle>
          <CardDescription>이 패널에서 등록한 발송 건 최근 30개 (3초 자동 갱신)</CardDescription>
        </CardHeader>
        <CardContent className="p-0">
          {statusLoading ? (
            <div className="flex justify-center py-10">
              <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />
            </div>
          ) : jobs.length === 0 ? (
            <div className="flex flex-col items-center justify-center py-10 text-center">
              <Send className="h-8 w-8 text-muted-foreground mb-3" />
              <p className="text-sm text-muted-foreground">발송 이력이 없습니다</p>
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead className="bg-muted/50 text-muted-foreground border-b">
                  <tr>
                    <th className="px-4 py-2.5 text-left font-medium">수신자</th>
                    <th className="px-4 py-2.5 text-left font-medium">메시지</th>
                    <th className="px-4 py-2.5 text-left font-medium">유형</th>
                    <th className="px-4 py-2.5 text-left font-medium">상태</th>
                    <th className="px-4 py-2.5 text-left font-medium whitespace-nowrap">등록 시각</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border">
                  {jobs.map((job) => (
                    <tr key={job.id} className="hover:bg-muted/30 transition-colors">
                      <td className="px-4 py-2.5 font-mono text-xs">
                        {formatPhone(job.recipient)}
                      </td>
                      <td className="px-4 py-2.5 max-w-[240px]">
                        <p className="truncate text-xs" title={job.message}>
                          {job.message}
                        </p>
                      </td>
                      <td className="px-4 py-2.5">
                        <SendTypeBadge type={job.sendType} />
                      </td>
                      <td className="px-4 py-2.5">
                        <StatusBadge status={job.status} />
                        {job.errorMessage && (
                          <p className="text-xs text-red-500 mt-0.5 max-w-[160px] truncate" title={job.errorMessage}>
                            {job.errorMessage}
                          </p>
                        )}
                      </td>
                      <td className="px-4 py-2.5 text-xs text-muted-foreground whitespace-nowrap">
                        {new Date(job.createdAt).toLocaleString("ko-KR", {
                          month: "2-digit", day: "2-digit",
                          hour: "2-digit", minute: "2-digit", second: "2-digit",
                        })}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </CardContent>
      </Card>

      {/* smsnow 대체 안내 */}
      <Card className="bg-muted/30 border-dashed">
        <CardContent className="pt-4 pb-4">
          <p className="text-xs text-muted-foreground leading-relaxed">
            <span className="font-semibold text-foreground">smsnow 앱 대체 정보</span><br />
            기존 <code className="bg-muted px-1 rounded text-xs">com.dotnamekorea.smsnow</code>는
            WebView에서 <code className="bg-muted px-1 rounded text-xs">dotname.co.kr/sendsms.php</code>를
            60초마다 폴링해 <code className="bg-muted px-1 rounded text-xs">sendLMS()</code> bridge로 SMS를 전송했습니다.
            RCS Sender APK는 WebSocket 실시간 push + Samsung Messages AccessibilityService를 통해
            SMS와 RCS 채팅+를 모두 지원하며, 이 패널에서 발송 테스트가 가능합니다.
          </p>
        </CardContent>
      </Card>
    </div>
  );
}
