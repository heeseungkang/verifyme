/**
 * 인증 방식별 인터랙티브 테스트 패널
 *
 * SMS 패널:  전화번호 입력 → OTP + 발송 대상 번호 표시 → 2초 폴링 → 상태 표시
 * 이메일 패널: 전화번호 입력 → targetEmail 표시 → 2초 폴링 → 상태 표시
 *
 * API Key 인증(X-API-Key)이 필요하므로 사용자가 대시보드에서 키를 선택합니다.
 */

import { useState, useEffect, useRef, useCallback } from "react";
import {
  smsVerifyRequest,
  smsVerifyStatus,
  emailVerifyRequest,
  emailVerifyStatus,
} from "@workspace/api-client-react";
import type { ApiKey } from "@workspace/api-client-react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import {
  Loader2,
  CheckCircle2,
  XCircle,
  Clock,
  MessageSquare,
  Mail,
  Copy,
  RefreshCw,
  ChevronDown,
} from "lucide-react";

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------
type VerifyMethod = "sms" | "email";

type PanelPhase =
  | { kind: "idle" }
  | { kind: "requesting" }
  | {
      kind: "polling";
      sessionId: string;
      smsInfo?: { otp: string; targetPhone: string; message: string };
      emailInfo?: { targetEmail: string; carrierEmailExamples: string[]; message: string };
      expiresAt: Date;
    }
  | { kind: "verified"; phone: string; carrier?: string; verifiedAt: string }
  | { kind: "expired" }
  | { kind: "error"; message: string };

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------
function formatCountdown(expiresAt: Date): string {
  const ms = expiresAt.getTime() - Date.now();
  if (ms <= 0) return "만료됨";
  const totalSec = Math.ceil(ms / 1000);
  const m = Math.floor(totalSec / 60);
  const s = totalSec % 60;
  return `${m}:${String(s).padStart(2, "0")}`;
}

function apiKeyHeaders(key: string): RequestInit {
  return { headers: { "X-API-Key": key } };
}

// ---------------------------------------------------------------------------
// PhoneInput — shared input area
// ---------------------------------------------------------------------------
function PhoneInput({
  value,
  onChange,
  onSubmit,
  disabled,
}: {
  value: string;
  onChange: (v: string) => void;
  onSubmit: () => void;
  disabled: boolean;
}) {
  return (
    <div className="flex gap-2">
      <Input
        type="tel"
        placeholder="예: 01012345678"
        value={value}
        onChange={(e) => onChange(e.target.value.replace(/[^0-9+]/g, ""))}
        onKeyDown={(e) => e.key === "Enter" && !disabled && onSubmit()}
        className="max-w-xs font-mono"
        disabled={disabled}
        maxLength={16}
      />
      <Button onClick={onSubmit} disabled={disabled || value.length < 9}>
        {disabled && <Loader2 className="h-4 w-4 animate-spin mr-2" />}
        인증 시작
      </Button>
    </div>
  );
}

// ---------------------------------------------------------------------------
// CopyButton
// ---------------------------------------------------------------------------
function CopyButton({ text }: { text: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <button
      type="button"
      onClick={() => {
        void navigator.clipboard.writeText(text).then(() => {
          setCopied(true);
          setTimeout(() => setCopied(false), 1500);
        });
      }}
      className="ml-1.5 inline-flex items-center text-muted-foreground hover:text-foreground transition-colors"
      title="클립보드에 복사"
    >
      {copied ? (
        <CheckCircle2 className="h-3.5 w-3.5 text-green-500" />
      ) : (
        <Copy className="h-3.5 w-3.5" />
      )}
    </button>
  );
}

// ---------------------------------------------------------------------------
// StatusBadge
// ---------------------------------------------------------------------------
function StatusBadge({ phase, expiresAt }: { phase: PanelPhase; expiresAt?: Date }) {
  const [countdown, setCountdown] = useState(expiresAt ? formatCountdown(expiresAt) : "");

  useEffect(() => {
    if (!expiresAt) return;
    const interval = setInterval(() => {
      setCountdown(formatCountdown(expiresAt));
    }, 500);
    return () => clearInterval(interval);
  }, [expiresAt]);

  if (phase.kind === "polling") {
    return (
      <Badge variant="secondary" className="gap-1.5 px-3 py-1">
        <Loader2 className="h-3.5 w-3.5 animate-spin" />
        대기 중
        {expiresAt && (
          <span className="ml-1 font-mono text-xs opacity-70">({countdown})</span>
        )}
      </Badge>
    );
  }
  if (phase.kind === "verified") {
    return (
      <Badge className="gap-1.5 px-3 py-1 bg-green-500/15 text-green-700 dark:text-green-400 border-green-500/30">
        <CheckCircle2 className="h-3.5 w-3.5" />
        인증 완료
        {phase.carrier && <span className="ml-1 opacity-70 uppercase text-xs">{phase.carrier}</span>}
      </Badge>
    );
  }
  if (phase.kind === "expired") {
    return (
      <Badge variant="destructive" className="gap-1.5 px-3 py-1">
        <XCircle className="h-3.5 w-3.5" />
        만료됨
      </Badge>
    );
  }
  if (phase.kind === "error") {
    return (
      <Badge variant="destructive" className="gap-1.5 px-3 py-1">
        <XCircle className="h-3.5 w-3.5" />
        오류
      </Badge>
    );
  }
  return null;
}

// ---------------------------------------------------------------------------
// ApiKeySelector
// ---------------------------------------------------------------------------
function ApiKeySelector({
  apiKeys,
  selected,
  onChange,
}: {
  apiKeys: ApiKey[];
  selected: string;
  onChange: (v: string) => void;
}) {
  if (apiKeys.length === 0) {
    return (
      <p className="text-sm text-destructive">
        API 키가 없습니다. 먼저 <strong>API 키</strong> 탭에서 키를 생성하세요.
      </p>
    );
  }
  return (
    <div className="flex items-center gap-2">
      <label className="text-sm font-medium text-muted-foreground whitespace-nowrap">API 키</label>
      <div className="relative max-w-xs">
        <select
          value={selected}
          onChange={(e) => onChange(e.target.value)}
          className="w-full appearance-none rounded-md border border-input bg-background px-3 py-1.5 text-sm pr-8 focus:outline-none focus:ring-2 focus:ring-ring"
        >
          {apiKeys.map((k) => (
            <option key={k.id} value={k.id}>
              {k.name} ({k.prefix}••••)
            </option>
          ))}
        </select>
        <ChevronDown className="pointer-events-none absolute right-2.5 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// SmsTestPanel
// ---------------------------------------------------------------------------
function SmsTestPanel({
  apiKeys,
  selectedKeyId,
  onKeyChange,
  getKeySecret,
}: {
  apiKeys: ApiKey[];
  selectedKeyId: string;
  onKeyChange: (id: string) => void;
  getKeySecret: (id: string) => string | undefined;
}) {
  const [phone, setPhone] = useState("");
  const [phase, setPhase] = useState<PanelPhase>({ kind: "idle" });
  const pollRef = useRef<ReturnType<typeof setInterval> | null>(null);

  const stopPolling = useCallback(() => {
    if (pollRef.current) {
      clearInterval(pollRef.current);
      pollRef.current = null;
    }
  }, []);

  useEffect(() => () => stopPolling(), [stopPolling]);

  const handleReset = useCallback(() => {
    stopPolling();
    setPhase({ kind: "idle" });
  }, [stopPolling]);

  const startVerify = useCallback(async () => {
    const secret = getKeySecret(selectedKeyId);
    if (!secret) return;
    stopPolling();
    setPhase({ kind: "requesting" });

    try {
      const res = await smsVerifyRequest({ phone }, apiKeyHeaders(secret));
      const expiresAt = new Date(res.expiresAt);

      setPhase({
        kind: "polling",
        sessionId: res.sessionId,
        expiresAt,
        smsInfo: {
          otp: res.otp,
          targetPhone: res.targetPhone,
          message: res.message,
        },
      });

      pollRef.current = setInterval(async () => {
        try {
          const status = await smsVerifyStatus(res.sessionId, apiKeyHeaders(secret));
          const effectiveStatus =
            status.status === "pending" && new Date() > expiresAt ? "expired" : status.status;

          if (effectiveStatus === "verified") {
            stopPolling();
            setPhase({
              kind: "verified",
              phone: status.phone,
              verifiedAt: status.verifiedAt ?? new Date().toISOString(),
            });
          } else if (effectiveStatus === "expired") {
            stopPolling();
            setPhase({ kind: "expired" });
          }
        } catch {
          // transient network error — keep polling
        }
      }, 2000);
    } catch (err: unknown) {
      const msg =
        err instanceof Error ? err.message : "알 수 없는 오류가 발생했습니다";
      setPhase({ kind: "error", message: msg });
    }
  }, [phone, selectedKeyId, getKeySecret, stopPolling]);

  const isDone =
    phase.kind === "verified" || phase.kind === "expired" || phase.kind === "error";
  const isBusy = phase.kind === "requesting" || phase.kind === "polling";

  return (
    <div className="space-y-5">
      <ApiKeySelector
        apiKeys={apiKeys}
        selected={selectedKeyId}
        onChange={onKeyChange}
      />

      {(phase.kind === "idle" || phase.kind === "error") && (
        <div className="space-y-3">
          <PhoneInput
            value={phone}
            onChange={setPhone}
            onSubmit={() => void startVerify()}
            disabled={isBusy || apiKeys.length === 0}
          />
          {phase.kind === "error" && (
            <p className="text-sm text-destructive">{phase.message}</p>
          )}
        </div>
      )}

      {phase.kind === "polling" && phase.smsInfo && (
        <div className="rounded-lg border border-border bg-muted/30 p-4 space-y-4">
          <div className="flex items-center justify-between">
            <StatusBadge phase={phase} expiresAt={phase.expiresAt} />
          </div>

          {/* OTP 표시 */}
          <div className="space-y-1">
            <p className="text-xs font-medium text-muted-foreground uppercase tracking-wide">
              인증번호 (사용자에게 표시)
            </p>
            <div className="flex items-center gap-2">
              <span className="font-mono text-3xl font-bold tracking-[0.3em] text-foreground">
                {phase.smsInfo.otp}
              </span>
              <CopyButton text={phase.smsInfo.otp} />
            </div>
          </div>

          {/* 발송 안내 */}
          <div className="rounded-md bg-background border border-border p-3 space-y-1.5">
            <p className="text-xs text-muted-foreground font-medium">발송 방법</p>
            <p className="text-sm">
              <span className="font-mono font-semibold text-foreground">
                {phase.smsInfo.otp}
              </span>
              {" "}을 문자로{" "}
              <span className="font-mono font-semibold text-primary">
                {phase.smsInfo.targetPhone}
              </span>
              <CopyButton text={phase.smsInfo.targetPhone} />
              {" "}으로 발송하세요.
            </p>
          </div>

          <div className="flex items-center gap-2 text-xs text-muted-foreground">
            <Loader2 className="h-3 w-3 animate-spin flex-shrink-0" />
            SMS 수신을 2초 간격으로 확인 중입니다...
          </div>
        </div>
      )}

      {phase.kind === "verified" && (
        <div className="rounded-lg border border-green-500/30 bg-green-500/5 p-4 space-y-3">
          <StatusBadge phase={phase} />
          <div className="space-y-1 text-sm">
            <p>
              <span className="text-muted-foreground">전화번호:</span>{" "}
              <span className="font-mono font-medium">{phase.phone}</span>
            </p>
            <p>
              <span className="text-muted-foreground">인증 시각:</span>{" "}
              <span className="font-mono">
                {new Date(phase.verifiedAt).toLocaleTimeString("ko-KR")}
              </span>
            </p>
          </div>
          <Button variant="outline" size="sm" onClick={handleReset} className="gap-1.5">
            <RefreshCw className="h-3.5 w-3.5" />
            다시 테스트
          </Button>
        </div>
      )}

      {phase.kind === "expired" && (
        <div className="rounded-lg border border-destructive/30 bg-destructive/5 p-4 space-y-3">
          <StatusBadge phase={phase} />
          <p className="text-sm text-muted-foreground">
            세션이 만료되었습니다. 다시 시도하려면 아래 버튼을 클릭하세요.
          </p>
          <Button variant="outline" size="sm" onClick={handleReset} className="gap-1.5">
            <RefreshCw className="h-3.5 w-3.5" />
            다시 시도
          </Button>
        </div>
      )}

      {isDone && phase.kind !== "verified" && phase.kind !== "expired" && phase.kind !== "error" ? null : null}
    </div>
  );
}

// ---------------------------------------------------------------------------
// EmailTestPanel
// ---------------------------------------------------------------------------
function EmailTestPanel({
  apiKeys,
  selectedKeyId,
  onKeyChange,
  getKeySecret,
}: {
  apiKeys: ApiKey[];
  selectedKeyId: string;
  onKeyChange: (id: string) => void;
  getKeySecret: (id: string) => string | undefined;
}) {
  const [phone, setPhone] = useState("");
  const [phase, setPhase] = useState<PanelPhase>({ kind: "idle" });
  const pollRef = useRef<ReturnType<typeof setInterval> | null>(null);

  const stopPolling = useCallback(() => {
    if (pollRef.current) {
      clearInterval(pollRef.current);
      pollRef.current = null;
    }
  }, []);

  useEffect(() => () => stopPolling(), [stopPolling]);

  const handleReset = useCallback(() => {
    stopPolling();
    setPhase({ kind: "idle" });
  }, [stopPolling]);

  const startVerify = useCallback(async () => {
    const secret = getKeySecret(selectedKeyId);
    if (!secret) return;
    stopPolling();
    setPhase({ kind: "requesting" });

    try {
      const res = await emailVerifyRequest({ phone }, apiKeyHeaders(secret));
      const expiresAt = new Date(res.expiresAt);

      setPhase({
        kind: "polling",
        sessionId: res.sessionId,
        expiresAt,
        emailInfo: {
          targetEmail: res.targetEmail,
          carrierEmailExamples: res.carrierEmailExamples ?? [],
          message: res.message,
        },
      });

      pollRef.current = setInterval(async () => {
        try {
          const status = await emailVerifyStatus(res.sessionId, apiKeyHeaders(secret));
          const effectiveStatus =
            status.status === "pending" && new Date() > expiresAt ? "expired" : status.status;

          if (effectiveStatus === "verified") {
            stopPolling();
            setPhase({
              kind: "verified",
              phone: status.phone,
              carrier: status.carrier ?? undefined,
              verifiedAt: status.verifiedAt ?? new Date().toISOString(),
            });
          } else if (effectiveStatus === "expired") {
            stopPolling();
            setPhase({ kind: "expired" });
          }
        } catch {
          // transient — keep polling
        }
      }, 2000);
    } catch (err: unknown) {
      const msg =
        err instanceof Error ? err.message : "알 수 없는 오류가 발생했습니다";
      setPhase({ kind: "error", message: msg });
    }
  }, [phone, selectedKeyId, getKeySecret, stopPolling]);

  const isBusy = phase.kind === "requesting" || phase.kind === "polling";

  return (
    <div className="space-y-5">
      <ApiKeySelector
        apiKeys={apiKeys}
        selected={selectedKeyId}
        onChange={onKeyChange}
      />

      {(phase.kind === "idle" || phase.kind === "error") && (
        <div className="space-y-3">
          <PhoneInput
            value={phone}
            onChange={setPhone}
            onSubmit={() => void startVerify()}
            disabled={isBusy || apiKeys.length === 0}
          />
          {phase.kind === "error" && (
            <p className="text-sm text-destructive">{phase.message}</p>
          )}
        </div>
      )}

      {phase.kind === "polling" && phase.emailInfo && (
        <div className="rounded-lg border border-border bg-muted/30 p-4 space-y-4">
          <div className="flex items-center justify-between">
            <StatusBadge phase={phase} expiresAt={phase.expiresAt} />
          </div>

          {/* 수신 이메일 주소 */}
          <div className="space-y-1">
            <p className="text-xs font-medium text-muted-foreground uppercase tracking-wide">
              이메일 수신 주소
            </p>
            <div className="flex items-center gap-2 flex-wrap">
              <span className="font-mono text-base font-semibold text-primary break-all">
                {phase.emailInfo.targetEmail}
              </span>
              <CopyButton text={phase.emailInfo.targetEmail} />
            </div>
          </div>

          {/* 통신사별 발신 주소 예시 */}
          {phase.emailInfo.carrierEmailExamples.length > 0 && (
            <div className="rounded-md bg-background border border-border p-3 space-y-2">
              <p className="text-xs text-muted-foreground font-medium">통신사별 발신 주소 예시</p>
              <div className="space-y-1">
                {[
                  { label: "SK", example: phone + "@7.co.kr" },
                  { label: "LG", example: phone + "@mmsmail.uplus.co.kr" },
                  { label: "KT", example: phone + "@ktfmms.magicn.com" },
                ].map(({ label, example }) => (
                  <div key={label} className="flex items-center gap-2 text-sm">
                    <span className="w-8 text-xs font-bold text-muted-foreground">{label}</span>
                    <span className="font-mono text-xs text-foreground">{example}</span>
                  </div>
                ))}
              </div>
              <p className="text-xs text-muted-foreground mt-2">
                위 발신 주소는 통신사 이메일 앱에서 자동으로 설정됩니다.
                <br />
                수신자를{" "}
                <span className="font-mono font-medium text-foreground">
                  {phase.emailInfo.targetEmail}
                </span>
                로 설정하고 빈 이메일을 발송하세요.
              </p>
            </div>
          )}

          <div className="flex items-center gap-2 text-xs text-muted-foreground">
            <Loader2 className="h-3 w-3 animate-spin flex-shrink-0" />
            이메일 수신을 2초 간격으로 확인 중입니다...
          </div>
        </div>
      )}

      {phase.kind === "verified" && (
        <div className="rounded-lg border border-green-500/30 bg-green-500/5 p-4 space-y-3">
          <StatusBadge phase={phase} />
          <div className="space-y-1 text-sm">
            <p>
              <span className="text-muted-foreground">전화번호:</span>{" "}
              <span className="font-mono font-medium">{phase.phone}</span>
            </p>
            {phase.carrier && (
              <p>
                <span className="text-muted-foreground">통신사:</span>{" "}
                <span className="font-mono font-medium uppercase">{phase.carrier}</span>
              </p>
            )}
            <p>
              <span className="text-muted-foreground">인증 시각:</span>{" "}
              <span className="font-mono">
                {new Date(phase.verifiedAt).toLocaleTimeString("ko-KR")}
              </span>
            </p>
          </div>
          <Button variant="outline" size="sm" onClick={handleReset} className="gap-1.5">
            <RefreshCw className="h-3.5 w-3.5" />
            다시 테스트
          </Button>
        </div>
      )}

      {phase.kind === "expired" && (
        <div className="rounded-lg border border-destructive/30 bg-destructive/5 p-4 space-y-3">
          <StatusBadge phase={phase} />
          <p className="text-sm text-muted-foreground">
            세션이 만료되었습니다. 다시 시도하려면 아래 버튼을 클릭하세요.
          </p>
          <Button variant="outline" size="sm" onClick={handleReset} className="gap-1.5">
            <RefreshCw className="h-3.5 w-3.5" />
            다시 시도
          </Button>
        </div>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// VerifyTestSection — SMS + 이메일 패널을 탭으로 묶은 섹션
// ---------------------------------------------------------------------------
export function VerifyTestSection({ apiKeys }: { apiKeys: ApiKey[] }) {
  const [method, setMethod] = useState<VerifyMethod>("sms");
  const [selectedKeyId, setSelectedKeyId] = useState<string>(apiKeys[0]?.id ?? "");

  // API Key 선택 시 실제 전체 key를 UI에 노출할 수 없음 (prefix만 저장됨)
  // 대신 apiKeys 배열에서 id로 찾아 "키 없음" 처리
  // 실제 secret은 API key 생성 시에만 반환되므로 여기서 사용 불가.
  // → 사용자가 직접 키 값을 입력하는 필드를 제공
  const [manualKey, setManualKey] = useState<string>("");
  const [showManualInput, setShowManualInput] = useState(false);

  const getKeySecret = useCallback(
    (_id: string): string | undefined => {
      return manualKey.trim() || undefined;
    },
    [manualKey],
  );

  return (
    <div className="space-y-6">
      {/* 안내 */}
      <div className="rounded-lg border border-amber-500/30 bg-amber-500/5 p-4">
        <p className="text-sm text-amber-800 dark:text-amber-300 font-medium mb-1">
          ⚠️ API 키 전체 값이 필요합니다
        </p>
        <p className="text-xs text-amber-700 dark:text-amber-400">
          보안상 API 키는 생성 시에만 전체 값이 표시됩니다.{" "}
          <strong>API 키</strong> 탭에서 키를 새로 생성하고 전체 값을 아래에 붙여넣기 하세요.
        </p>
      </div>

      {/* API Key 입력 */}
      <div className="space-y-2">
        <label className="text-sm font-medium">API 키 입력</label>
        <div className="flex gap-2 items-center">
          <Input
            type={showManualInput ? "text" : "password"}
            placeholder="vm_live_••••••••••••••••"
            value={manualKey}
            onChange={(e) => setManualKey(e.target.value)}
            className="max-w-sm font-mono text-sm"
          />
          <button
            type="button"
            onClick={() => setShowManualInput((v) => !v)}
            className="text-xs text-muted-foreground hover:text-foreground underline"
          >
            {showManualInput ? "숨기기" : "보기"}
          </button>
        </div>
      </div>

      {/* 방식 탭 */}
      <div className="flex gap-1 border-b border-border pb-0">
        {(["sms", "email"] as const).map((m) => (
          <button
            key={m}
            onClick={() => setMethod(m)}
            className={`flex items-center gap-2 px-4 py-2.5 text-sm font-medium border-b-2 transition-colors -mb-px ${
              method === m
                ? "border-primary text-primary"
                : "border-transparent text-muted-foreground hover:text-foreground"
            }`}
          >
            {m === "sms" ? (
              <MessageSquare className="h-4 w-4" />
            ) : (
              <Mail className="h-4 w-4" />
            )}
            {m === "sms" ? "SMS 인증" : "이메일 인증"}
          </button>
        ))}
      </div>

      {/* 패널 */}
      <div className="pt-2">
        {method === "sms" ? (
          <SmsTestPanel
            apiKeys={apiKeys}
            selectedKeyId={selectedKeyId}
            onKeyChange={setSelectedKeyId}
            getKeySecret={getKeySecret}
          />
        ) : (
          <EmailTestPanel
            apiKeys={apiKeys}
            selectedKeyId={selectedKeyId}
            onKeyChange={setSelectedKeyId}
            getKeySecret={getKeySecret}
          />
        )}
      </div>

      {/* 구분선 + 안내 */}
      <div className="border-t border-border pt-4">
        <p className="text-xs text-muted-foreground">
          SMS/이메일 인증은 쿼터에서 차감되지 않습니다. 자유롭게 테스트하세요.
        </p>
      </div>
    </div>
  );
}
