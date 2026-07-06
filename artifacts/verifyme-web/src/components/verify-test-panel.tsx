/**
 * 인증 방식별 인터랙티브 테스트 패널
 *
 * 통신사 패널:
 *   - KT 서브탭:  이름/주민번호/통신사(kt|kt_mvno)/번호 → 자동화 → OTP → 확인
 *   - LG 서브탭:  이름/성별/생년월일(YYYYMMDD)/통신사(lgu|lgu_mvno)/번호 → 자동화 → OTP → 확인
 * SMS 패널:     전화번호 → OTP 발송 → 2초 폴링 → 상태 표시
 * 이메일 패널:  전화번호 → targetEmail 표시 → 2초 폴링 → 상태 표시
 */

import { useState, useEffect, useRef, useCallback } from "react";
import { validateCarrierSelect } from "@/lib/carrier-validation";
import { resolvePortal, buildCarrierFailure } from "@/lib/carrier-failure";
import type { CarrierCode, CarrierSubTab } from "@/lib/carrier-failure";
import { formatPhoneDisplay } from "@/lib/utils";
import {
  smsVerifyRequest,
  smsVerifyStatus,
  emailVerifyRequest,
  emailVerifyStatus,
  useGetMe,
} from "@workspace/api-client-react";
import type { ApiKey } from "@workspace/api-client-react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { getBaseUrl } from "@/lib/api";
import {
  Loader2,
  CheckCircle2,
  XCircle,
  Clock,
  MessageSquare,
  Mail,
  Smartphone,
  Copy,
  RefreshCw,
  ChevronDown,
  Eye,
  EyeOff,
  Shield,
  CreditCard,
  Monitor,
  Car,
} from "lucide-react";

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------
type VerifyMethod = "carrier" | "sms" | "email" | "id-card" | "driver-license";
// CarrierSubTab imported from @/lib/carrier-failure

type IdCardPhase =
  | { kind: "idle" }
  | { kind: "requesting" }
  | { kind: "polling"; sessionId: string; expiresAt: Date; step: string }
  | { kind: "verified"; name: string; message: string; verifiedAt: string | null }
  | { kind: "failed"; error: string }
  | { kind: "expired" }
  | { kind: "error"; message: string };

type IdCardSetupPhase =
  | { kind: "idle" }
  | { kind: "requesting" }        // setup/request 진행 중 (브라우저가 번호 입력 + 문자 발송)
  | { kind: "awaiting_otp" }      // SMS 발송됨, OTP 입력 대기
  | { kind: "confirming" }        // setup/confirm 진행 중 (OTP + PIN 입력)
  | { kind: "complete" }          // 인증서 등록 완료
  | { kind: "error"; message: string };

type IdCardSetupInfo = {
  isSetup: boolean;
  sessionActive: boolean;
  phone: string | null;
  name: string | null;
  birthdate: string | null;
  method: "shared-cert" | "financial-cert";
  methodPref: "shared-cert" | "financial-cert" | "auto";
  sharedCertAvailable: boolean;
};

type PanelPhase =
  | { kind: "idle" }
  | { kind: "requesting" }
  | {
      kind: "polling";
      sessionId: string;
      smsInfo?: { otp: string; targetPhone: string; message: string };
      emailInfo?: { targetEmail: string; code: string; exampleSender: string };
      expiresAt: Date;
      lastError?: string | null;
    }
  | { kind: "verified"; phone: string; carrier?: string; verifiedAt: string }
  | { kind: "expired" }
  | { kind: "error"; message: string };

// CarrierCode imported from @/lib/carrier-failure

type CarrierPhase =
  | { kind: "idle" }
  | { kind: "requesting" }
  | { kind: "waiting_automation"; sessionId: string; expiresAt: Date }
  | { kind: "awaiting_otp"; sessionId: string; expiresAt: Date }
  | { kind: "confirming"; sessionId: string }
  | { kind: "verified"; verifiedAt: string }
  | { kind: "failed"; reason: string; guidance?: string }
  | { kind: "expired" }
  | { kind: "error"; message: string };

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------
export const KT_CARRIER_OPTIONS: { value: CarrierCode; label: string }[] = [
  { value: "kt",       label: "KT" },
  { value: "kt_mvno",  label: "KT알뜰폰" },
  { value: "skt",      label: "SK텔레콤 (SKT)" },
  { value: "skt_mvno", label: "SKT알뜰폰" },
  { value: "lgu",      label: "LG U+" },
  { value: "lgu_mvno", label: "LGU+ 알뜰폰" },
];

export const LGU_CARRIER_OPTIONS: { value: CarrierCode; label: string }[] = [
  { value: "lgu_mvno", label: "LGU+ 알뜰폰" },
  { value: "lgu",      label: "LG U+ (정규)" },
];

export const SKT_CARRIER_OPTIONS: { value: CarrierCode; label: string }[] = [
  { value: "skt",      label: "SK텔레콤 (SKT)" },
  { value: "skt_mvno", label: "SKT 알뜰폰" },
];

const ALL_CARRIER_OPTIONS: { value: CarrierCode; label: string }[] = [
  { value: "kt",       label: "KT" },
  { value: "skt",      label: "SK텔레콤 (SKT)" },
  { value: "lgu",      label: "LG U+" },
  { value: "kt_mvno",  label: "KT알뜰폰" },
  { value: "skt_mvno", label: "SKT알뜰폰" },
  { value: "lgu_mvno", label: "LG U+알뜰폰" },
];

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

async function apiFetch<T>(path: string, options: RequestInit): Promise<T> {
  const res = await fetch(path, options);
  const data = (await res.json()) as T & { error?: string };
  if (!res.ok) {
    throw new Error((data as { error?: string }).error ?? `HTTP ${res.status}`);
  }
  return data;
}

/** Convert YYYYMMDD (8-digit) → YYMMDD (6-digit). Passthrough if already 6. */
export function toYYMMDD(v: string): string {
  const digits = v.replace(/[^0-9]/g, "");
  if (digits.length === 8) return digits.slice(2);
  return digits.slice(0, 6);
}

// resolvePortal and buildCarrierFailure are imported from @/lib/carrier-failure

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
// Countdown
// ---------------------------------------------------------------------------
function Countdown({ expiresAt }: { expiresAt: Date }) {
  const [text, setText] = useState(formatCountdown(expiresAt));
  useEffect(() => {
    const t = setInterval(() => setText(formatCountdown(expiresAt)), 500);
    return () => clearInterval(t);
  }, [expiresAt]);
  return <span className="font-mono text-xs opacity-70">({text})</span>;
}

// ---------------------------------------------------------------------------
// LiveShot — automation progress (text-only, no screenshot)
// ---------------------------------------------------------------------------
function LiveShot({ step }: { image?: string | null; step: string | null }) {
  return (
    <div className="rounded-lg border border-border bg-muted/20 px-4 py-3 flex items-center gap-3">
      <span className="relative flex h-2 w-2 flex-shrink-0">
        <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-blue-400 opacity-75" />
        <span className="relative inline-flex rounded-full h-2 w-2 bg-blue-500" />
      </span>
      <div className="min-w-0">
        <p className="text-[11px] font-medium text-muted-foreground uppercase tracking-wider">자동화 진행 중</p>
        <p className="text-sm text-foreground truncate">{step ?? "준비 중…"}</p>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// PhoneInput — shared input for SMS/email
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
// StatusBadge
// ---------------------------------------------------------------------------
function StatusBadge({ phase, expiresAt }: { phase: PanelPhase; expiresAt?: Date }) {
  if (phase.kind === "polling") {
    return (
      <Badge variant="secondary" className="gap-1.5 px-3 py-1">
        <Loader2 className="h-3.5 w-3.5 animate-spin" />
        대기 중
        {expiresAt && <Countdown expiresAt={expiresAt} />}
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
        <Clock className="h-3.5 w-3.5" />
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
// useCarrierFlow — shared automation logic for KT / LGU+ panels
// ---------------------------------------------------------------------------
export function useCarrierFlow(getAuthHeaders: () => Record<string, string> | null) {
  const [phase, setPhase] = useState<CarrierPhase>({ kind: "idle" });
  const [otp, setOtp] = useState("");
  const [shot, setShot] = useState<{ image: string | null; step: string | null; done: boolean }>({
    image: null, step: null, done: false,
  });
  const pollRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const shotRef = useRef<ReturnType<typeof setInterval> | null>(null);
  // Saved from the most recent startVerify call so confirmOtp can build rich failure messages.
  const lastCarrierRef = useRef<CarrierCode>("kt");
  const lastPortalRef = useRef<"kt" | "skt" | "lgu" | undefined>(undefined);

  const stopPolling = useCallback(() => {
    if (pollRef.current) { clearInterval(pollRef.current); pollRef.current = null; }
  }, []);

  const stopShotPolling = useCallback(() => {
    if (shotRef.current) { clearInterval(shotRef.current); shotRef.current = null; }
  }, []);

  const startShotPolling = useCallback(
    (sessionId: string, authHeaders: Record<string, string>) => {
      stopShotPolling();
      const poll = async () => {
        try {
          const data = await apiFetch<{ image: string | null; step: string | null; done: boolean }>(
            `/api/v1/verify/carrier/screenshot/${sessionId}`,
            { headers: authHeaders },
          );
          setShot({ image: data.image, step: data.step, done: data.done });
          if (data.done) stopShotPolling();
        } catch { /* transient */ }
      };
      void poll();
      shotRef.current = setInterval(() => void poll(), 1200);
    },
    [stopShotPolling],
  );

  useEffect(() => () => { stopPolling(); stopShotPolling(); }, [stopPolling, stopShotPolling]);

  const reset = useCallback(() => {
    stopPolling();
    stopShotPolling();
    setShot({ image: null, step: null, done: false });
    setPhase({ kind: "idle" });
    setOtp("");
  }, [stopPolling, stopShotPolling]);

  const startVerify = useCallback(async (payload: {
    name: string; birthdate: string; genderDigit: string; carrier: CarrierCode; phone: string;
    portal?: "kt" | "skt" | "lgu";
  }) => {
    const authHeaders = getAuthHeaders();
    if (!authHeaders) return;
    lastCarrierRef.current = payload.carrier;
    lastPortalRef.current = payload.portal;
    stopPolling();
    setPhase({ kind: "requesting" });

    try {
      const res = await apiFetch<{ sessionId: string; expiresAt: string }>(
        "/api/v1/verify/carrier/request",
        {
          method: "POST",
          headers: { ...authHeaders, "Content-Type": "application/json" },
          body: JSON.stringify(payload),
        },
      );

      const expiresAt = new Date(res.expiresAt);
      setPhase({ kind: "waiting_automation", sessionId: res.sessionId, expiresAt });
      setShot({ image: null, step: "준비 중", done: false });
      startShotPolling(res.sessionId, authHeaders);

      pollRef.current = setInterval(async () => {
        try {
          const status = await apiFetch<{ status: string; error?: string | null }>(
            `/api/v1/verify/carrier/status/${res.sessionId}`,
            { headers: authHeaders },
          );
          if (status.status === "awaiting_otp") {
            stopPolling();
            setPhase({ kind: "awaiting_otp", sessionId: res.sessionId, expiresAt });
          } else if (status.status === "failed") {
            stopPolling(); stopShotPolling();
            const { reason, guidance } = buildCarrierFailure(
              status.error,
              payload.portal,
              payload.carrier,
            );
            setPhase({ kind: "failed", reason, guidance });
          } else if (status.status === "expired" || new Date() > expiresAt) {
            stopPolling(); stopShotPolling();
            setPhase({ kind: "expired" });
          }
        } catch { /* transient */ }
      }, 2000);
    } catch (err: unknown) {
      stopShotPolling();
      setPhase({ kind: "error", message: err instanceof Error ? err.message : "알 수 없는 오류" });
    }
  }, [getAuthHeaders, stopPolling, stopShotPolling, startShotPolling]);

  const confirmOtp = useCallback(async (sessionId: string) => {
    const authHeaders = getAuthHeaders();
    if (!authHeaders) return;
    stopShotPolling();
    setPhase({ kind: "confirming", sessionId });

    try {
      const raw = await fetch("/api/v1/verify/carrier/confirm", {
        method: "POST",
        headers: { ...authHeaders, "Content-Type": "application/json" },
        body: JSON.stringify({ sessionId, code: otp.trim() }),
      });
      const data = (await raw.json()) as {
        verified?: boolean;
        verifiedAt?: string;
        error?: string;
        code?: string;
      };

      if (raw.ok && data.verified) {
        setPhase({ kind: "verified", verifiedAt: data.verifiedAt ?? new Date().toISOString() });
        return;
      }

      // Session expired
      if (raw.status === 410) {
        setPhase({ kind: "expired" });
        return;
      }

      // Automation-level failure (AUTOMATION_ERROR / SESSION_LOST): show portal + cause
      if (data.code === "AUTOMATION_ERROR" || data.code === "SESSION_LOST") {
        const { reason, guidance } = buildCarrierFailure(
          data.code,
          lastPortalRef.current,
          lastCarrierRef.current,
        );
        setPhase({ kind: "failed", reason, guidance });
        return;
      }

      // OTP 불일치 (HTTP 422, code 없음): 간단한 안내 유지
      if (raw.status === 422) {
        setPhase({ kind: "failed", reason: "인증번호가 올바르지 않습니다. 다시 확인해주세요." });
        return;
      }

      // 그 외 HTTP 오류 (409 세션 충돌 등)
      setPhase({ kind: "error", message: data.error ?? `HTTP ${raw.status}` });
    } catch (err: unknown) {
      setPhase({ kind: "error", message: err instanceof Error ? err.message : "확인 중 오류" });
    }
  }, [otp, getAuthHeaders, stopShotPolling]);

  return { phase, otp, setOtp, shot, reset, startVerify, confirmOtp };
}

// ---------------------------------------------------------------------------
// CarrierResultViews — shared result UI for KT/LG panels
// ---------------------------------------------------------------------------
export function CarrierResultViews({
  phase, otp, setOtp, shot, reset, confirmOtp,
  portalLabel, formName, formPhone, formCarrierLabel,
  waitingMessage,
}: {
  phase: CarrierPhase;
  otp: string;
  setOtp: (v: string) => void;
  shot: { image: string | null; step: string | null; done: boolean };
  reset: () => void;
  confirmOtp: (sessionId: string) => void;
  portalLabel: string;
  formName: string;
  formPhone: string;
  formCarrierLabel: string;
  waitingMessage?: string;
}) {
  return (
    <>
      {/* 자동화 진행 중 */}
      {phase.kind === "waiting_automation" && (
        <div className="rounded-lg border border-border bg-muted/30 p-4 space-y-3">
          <div className="flex items-center gap-2">
            <Loader2 className="h-4 w-4 animate-spin text-primary" />
            <span className="text-sm font-medium">{portalLabel}에서 인증번호 발송 중…</span>
            <Countdown expiresAt={phase.expiresAt} />
          </div>
          <p className="text-xs text-muted-foreground">
            {waitingMessage ?? "통신사 인증 페이지에서 정보를 입력하고 인증번호를 발송하고 있습니다."} 잠시 기다려주세요.
          </p>
          <LiveShot image={shot.image} step={shot.step} />
        </div>
      )}

      {/* OTP 입력 대기 */}
      {phase.kind === "awaiting_otp" && (
        <div className="rounded-lg border border-primary/30 bg-primary/5 p-4 space-y-4">
          <div className="flex items-center gap-2">
            <CheckCircle2 className="h-4 w-4 text-primary" />
            <span className="text-sm font-medium text-primary">인증번호가 발송되었습니다</span>
            <Countdown expiresAt={phase.expiresAt} />
          </div>
          {shot.step && <LiveShot step={shot.step} />}
          <p className="text-sm text-muted-foreground">
            <span className="font-mono font-semibold text-foreground">{formPhone}</span>으로
            받은 인증번호를 아래에 입력하세요.
          </p>
          <div className="flex gap-2">
            <Input
              type="text"
              inputMode="numeric"
              placeholder="인증번호 4자리"
              value={otp}
              onChange={(e) => setOtp(e.target.value.replace(/[^0-9]/g, "").slice(0, 8))}
              onKeyDown={(e) => { if (e.key === "Enter" && otp.length >= 4) confirmOtp(phase.sessionId); }}
              className="max-w-[160px] font-mono text-lg tracking-widest text-center"
              maxLength={8}
              autoFocus
            />
            <Button onClick={() => confirmOtp(phase.sessionId)} disabled={otp.length < 4}>
              인증 확인
            </Button>
            <Button variant="ghost" size="sm" onClick={reset}>취소</Button>
          </div>
        </div>
      )}

      {/* 확인 중 */}
      {phase.kind === "confirming" && (
        <div className="rounded-lg border border-border bg-muted/30 p-4 flex items-center gap-2">
          <Loader2 className="h-4 w-4 animate-spin text-primary" />
          <span className="text-sm">인증번호 확인 중…</span>
        </div>
      )}

      {/* 인증 완료 */}
      {phase.kind === "verified" && (
        <div className="rounded-lg border border-green-500/30 bg-green-500/5 p-4 space-y-3">
          <div className="flex items-center gap-2">
            <CheckCircle2 className="h-5 w-5 text-green-500" />
            <span className="font-medium text-green-700 dark:text-green-400">본인인증 완료</span>
          </div>
          <div className="space-y-1 text-sm">
            <p><span className="text-muted-foreground">이름:</span> <span className="font-medium">{formName}</span></p>
            <p><span className="text-muted-foreground">전화번호:</span> <span className="font-mono font-medium">{formPhone}</span></p>
            <p><span className="text-muted-foreground">통신사:</span> <span className="font-medium">{formCarrierLabel}</span></p>
            <p>
              <span className="text-muted-foreground">인증 시각:</span>{" "}
              <span className="font-mono">{new Date(phase.verifiedAt).toLocaleTimeString("ko-KR")}</span>
            </p>
          </div>
          <Button variant="outline" size="sm" onClick={reset} className="gap-1.5">
            <RefreshCw className="h-3.5 w-3.5" />다시 테스트
          </Button>
        </div>
      )}

      {/* 실패 */}
      {phase.kind === "failed" && (
        <div className="rounded-lg border border-destructive/30 bg-destructive/5 p-4 space-y-3">
          <div className="flex items-center gap-2">
            <XCircle className="h-4 w-4 text-destructive" />
            <span className="font-medium text-destructive">인증 실패</span>
          </div>
          <p className="text-sm text-muted-foreground">{phase.reason}</p>
          {phase.guidance && (
            <p className="text-xs text-muted-foreground/90 rounded-md bg-muted/50 border border-border px-3 py-2">
              {phase.guidance}
            </p>
          )}
          {shot.step && <LiveShot step={shot.step} />}
          <Button variant="outline" size="sm" onClick={reset} className="gap-1.5">
            <RefreshCw className="h-3.5 w-3.5" />다시 시도
          </Button>
        </div>
      )}

      {/* 만료 */}
      {phase.kind === "expired" && (
        <div className="rounded-lg border border-destructive/30 bg-destructive/5 p-4 space-y-3">
          <div className="flex items-center gap-2">
            <Clock className="h-4 w-4 text-destructive" />
            <span className="font-medium text-destructive">세션 만료</span>
          </div>
          <p className="text-sm text-muted-foreground">5분이 경과하여 세션이 만료되었습니다.</p>
          <Button variant="outline" size="sm" onClick={reset} className="gap-1.5">
            <RefreshCw className="h-3.5 w-3.5" />다시 시도
          </Button>
        </div>
      )}
    </>
  );
}

// ---------------------------------------------------------------------------
// AutoCarrierSubPanel — 6개 통신사 전체, 자동 포털 선택
// ---------------------------------------------------------------------------
function AutoCarrierSubPanel({ getAuthHeaders }: { getAuthHeaders: () => Record<string, string> | null }) {
  const [form, setForm] = useState({
    name: "",
    gender: "남성" as "남성" | "여성",
    birthdateDisplay: "",
    carrier: "kt" as CarrierCode,
    phone: "",
  });
  const [carrierMismatch, setCarrierMismatch] = useState<string | null>(null);

  const { phase, otp, setOtp, shot, reset, startVerify, confirmOtp } = useCarrierFlow(getAuthHeaders);

  const isBusy =
    phase.kind === "requesting" ||
    phase.kind === "waiting_automation" ||
    phase.kind === "confirming";

  const resolveGenderDigit = (): string => {
    const isPost2000 = form.birthdateDisplay.length === 8
      ? parseInt(form.birthdateDisplay.slice(0, 4), 10) >= 2000
      : false;
    if (form.gender === "남성") return isPost2000 ? "3" : "1";
    return isPost2000 ? "4" : "2";
  };

  const handleStart = () => {
    if (carrierMismatch) return;
    const digits = form.birthdateDisplay.replace(/[^0-9]/g, "");
    const birthdate = toYYMMDD(digits);
    void startVerify({
      name: form.name.trim(),
      birthdate,
      genderDigit: resolveGenderDigit(),
      carrier: form.carrier,
      phone: form.phone.trim(),
      // portal 미지정 → 백엔드에서 carrier 코드 기반으로 자동 선택
      //   kt/kt_mvno   → accounts.kt.com (KT 통합 포털)
      //   skt/skt_mvno → mpost.sktelecom.com (SKT 공인알림문자)
      //   lgu/lgu_mvno → mpost.uplus.co.kr  (LGU+ 공인알림문자)
    });
  };

  const carrierLabel = ALL_CARRIER_OPTIONS.find((o) => o.value === form.carrier)?.label ?? form.carrier;

  const portalHint: Record<CarrierCode, string> = {
    kt:       "accounts.kt.com (KT 통합 포털)",
    kt_mvno:  "accounts.kt.com (KT 통합 포털)",
    skt:      "mpost.sktelecom.com (SKT 공인알림문자)",
    skt_mvno: "mpost.sktelecom.com (SKT 공인알림문자)",
    lgu:      "mpost.uplus.co.kr (LGU+ 공인알림문자)",
    lgu_mvno: "mpost.uplus.co.kr (LGU+ 공인알림문자)",
  };

  return (
    <div className="space-y-5">
      {(phase.kind === "idle" || phase.kind === "error") && (
        <div className="space-y-4">
          <div className="rounded-md bg-muted/50 border border-border px-4 py-3 text-sm text-muted-foreground">
            통신사를 선택하면 해당 인증 포털이 자동으로 선택됩니다.
            <span className="block mt-1 text-xs opacity-70">사용 포털: {portalHint[form.carrier]}</span>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div className="space-y-1.5">
              <label className="text-xs font-medium text-muted-foreground">이름</label>
              <Input
                placeholder="홍길동"
                value={form.name}
                onChange={(e) => setForm((f) => ({ ...f, name: e.target.value }))}
                disabled={isBusy}
              />
            </div>

            <div className="space-y-1.5">
              <label className="text-xs font-medium text-muted-foreground">성별</label>
              <div className="flex gap-2">
                {(["남성", "여성"] as const).map((g) => (
                  <button
                    key={g}
                    type="button"
                    onClick={() => setForm((f) => ({ ...f, gender: g }))}
                    disabled={isBusy}
                    className={`flex-1 rounded-md border px-3 py-2 text-sm font-medium transition-colors ${
                      form.gender === g
                        ? "border-primary bg-primary text-primary-foreground"
                        : "border-input bg-background text-foreground hover:bg-muted"
                    } disabled:opacity-50`}
                  >
                    {g}
                  </button>
                ))}
              </div>
            </div>

            <div className="space-y-1.5">
              <label className="text-xs font-medium text-muted-foreground">
                생년월일 <span className="text-muted-foreground/60">(YYYYMMDD, 8자리)</span>
              </label>
              <Input
                placeholder="19760201"
                value={form.birthdateDisplay}
                onChange={(e) =>
                  setForm((f) => ({
                    ...f,
                    birthdateDisplay: e.target.value.replace(/[^0-9]/g, "").slice(0, 8),
                  }))
                }
                maxLength={8}
                className="font-mono"
                disabled={isBusy}
              />
            </div>

            <div className="space-y-1.5">
              <label className="text-xs font-medium text-muted-foreground">통신사</label>
              <div className="relative">
                <select
                  value={form.carrier}
                  onChange={(e) => {
                    const { code, mismatch } = validateCarrierSelect(
                      e.target.value,
                      e.target.selectedOptions[0]?.text ?? "",
                      ALL_CARRIER_OPTIONS,
                    );
                    setCarrierMismatch(mismatch);
                    setForm((f) => ({ ...f, carrier: code as CarrierCode }));
                  }}
                  disabled={isBusy}
                  className={`w-full appearance-none rounded-md border bg-background px-3 py-2 text-sm pr-8 focus:outline-none focus:ring-2 focus:ring-ring ${carrierMismatch ? "border-destructive" : "border-input"}`}
                >
                  {ALL_CARRIER_OPTIONS.map((o) => (
                    <option key={o.value} value={o.value}>{o.label}</option>
                  ))}
                </select>
                <ChevronDown className="pointer-events-none absolute right-2.5 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
              </div>
              {carrierMismatch && (
                <p className="text-xs text-destructive mt-1">{carrierMismatch}</p>
              )}
            </div>

            <div className="space-y-1.5 sm:col-span-2">
              <label className="text-xs font-medium text-muted-foreground">휴대폰 번호</label>
              <div className="flex gap-2">
                <Input
                  type="tel"
                  placeholder="01012345678"
                  value={form.phone}
                  onChange={(e) =>
                    setForm((f) => ({ ...f, phone: e.target.value.replace(/[^0-9]/g, "").slice(0, 11) }))
                  }
                  maxLength={11}
                  className="max-w-xs font-mono"
                  disabled={isBusy}
                  onKeyDown={(e) => { if (e.key === "Enter" && !isBusy) handleStart(); }}
                />
                <Button
                  onClick={handleStart}
                  disabled={
                    isBusy ||
                    !!carrierMismatch ||
                    !form.name.trim() ||
                    form.birthdateDisplay.replace(/[^0-9]/g, "").length < 6 ||
                    form.phone.length < 10 ||
                    !getAuthHeaders()
                  }
                >
                  {isBusy && <Loader2 className="h-4 w-4 animate-spin mr-2" />}
                  인증번호 받기
                </Button>
              </div>
            </div>
          </div>

          {phase.kind === "error" && (
            <div className="rounded-md border border-destructive/30 bg-destructive/5 px-4 py-3 text-sm text-destructive">
              {phase.message}
            </div>
          )}
        </div>
      )}

      <CarrierResultViews
        phase={phase}
        otp={otp}
        setOtp={setOtp}
        shot={shot}
        reset={reset}
        confirmOtp={confirmOtp}
        portalLabel={portalHint[form.carrier].split(" ")[0]}
        formName={form.name}
        formPhone={form.phone}
        formCarrierLabel={carrierLabel}
      />
    </div>
  );
}

// ---------------------------------------------------------------------------
// KtCarrierSubPanel
// ---------------------------------------------------------------------------
function KtCarrierSubPanel({ getAuthHeaders }: { getAuthHeaders: () => Record<string, string> | null }) {
  const [form, setForm] = useState({
    name: "",
    birthdate: "",
    genderDigit: "1",
    carrier: "kt" as CarrierCode,
    phone: "",
  });
  const [carrierMismatch, setCarrierMismatch] = useState<string | null>(null);

  const { phase, otp, setOtp, shot, reset, startVerify, confirmOtp } = useCarrierFlow(getAuthHeaders);

  const isBusy =
    phase.kind === "requesting" ||
    phase.kind === "waiting_automation" ||
    phase.kind === "confirming";

  const isActive =
    phase.kind !== "idle" && phase.kind !== "error";

  const handleStart = () => {
    if (carrierMismatch) return;
    void startVerify({
      name: form.name.trim(),
      birthdate: form.birthdate.trim(),
      genderDigit: form.genderDigit,
      carrier: form.carrier,
      phone: form.phone.trim(),
      portal: "kt",
    });
  };

  const carrierLabel = KT_CARRIER_OPTIONS.find((o) => o.value === form.carrier)?.label ?? form.carrier;

  return (
    <div className="space-y-5">
      {(phase.kind === "idle" || phase.kind === "error") && (
        <div className="space-y-4">
          <div className="rounded-md bg-blue-500/5 border border-blue-500/20 px-4 py-3 text-sm text-blue-700 dark:text-blue-300">
            KT 통합 포털 (accounts.kt.com)을 통해 본인인증을 진행합니다.
            KT, SKT, LG U+ 및 알뜰폰 전체 통신사를 지원합니다.
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div className="space-y-1.5">
              <label className="text-xs font-medium text-muted-foreground">이름</label>
              <Input
                placeholder="홍길동"
                value={form.name}
                onChange={(e) => setForm((f) => ({ ...f, name: e.target.value }))}
                disabled={isBusy}
              />
            </div>

            <div className="space-y-1.5">
              <label className="text-xs font-medium text-muted-foreground">주민번호 앞 6자리</label>
              <Input
                placeholder="760201 (YYMMDD)"
                value={form.birthdate}
                onChange={(e) =>
                  setForm((f) => ({ ...f, birthdate: e.target.value.replace(/[^0-9]/g, "").slice(0, 6) }))
                }
                maxLength={6}
                className="font-mono"
                disabled={isBusy}
              />
            </div>

            <div className="space-y-1.5">
              <label className="text-xs font-medium text-muted-foreground">주민번호 뒷 1자리 (성별코드)</label>
              <div className="relative">
                <select
                  value={form.genderDigit}
                  onChange={(e) => setForm((f) => ({ ...f, genderDigit: e.target.value }))}
                  disabled={isBusy}
                  className="w-full appearance-none rounded-md border border-input bg-background px-3 py-2 text-sm pr-8 focus:outline-none focus:ring-2 focus:ring-ring"
                >
                  <option value="1">1 — 남자 (2000년 이전)</option>
                  <option value="2">2 — 여자 (2000년 이전)</option>
                  <option value="3">3 — 남자 (2000년 이후)</option>
                  <option value="4">4 — 여자 (2000년 이후)</option>
                </select>
                <ChevronDown className="pointer-events-none absolute right-2.5 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
              </div>
            </div>

            <div className="space-y-1.5">
              <label className="text-xs font-medium text-muted-foreground">통신사</label>
              <div className="relative">
                <select
                  value={form.carrier}
                  onChange={(e) => {
                    const { code, mismatch } = validateCarrierSelect(
                      e.target.value,
                      e.target.selectedOptions[0]?.text ?? "",
                      KT_CARRIER_OPTIONS,
                    );
                    setCarrierMismatch(mismatch);
                    setForm((f) => ({ ...f, carrier: code as CarrierCode }));
                  }}
                  disabled={isBusy}
                  className={`w-full appearance-none rounded-md border bg-background px-3 py-2 text-sm pr-8 focus:outline-none focus:ring-2 focus:ring-ring ${carrierMismatch ? "border-destructive" : "border-input"}`}
                >
                  {KT_CARRIER_OPTIONS.map((o) => (
                    <option key={o.value} value={o.value}>{o.label}</option>
                  ))}
                </select>
                <ChevronDown className="pointer-events-none absolute right-2.5 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
              </div>
              {carrierMismatch && (
                <p className="text-xs text-destructive mt-1">{carrierMismatch}</p>
              )}
            </div>

            <div className="space-y-1.5 sm:col-span-2">
              <label className="text-xs font-medium text-muted-foreground">휴대폰 번호</label>
              <div className="flex gap-2">
                <Input
                  type="tel"
                  placeholder="01012345678"
                  value={form.phone}
                  onChange={(e) =>
                    setForm((f) => ({ ...f, phone: e.target.value.replace(/[^0-9]/g, "").slice(0, 11) }))
                  }
                  maxLength={11}
                  className="max-w-xs font-mono"
                  disabled={isBusy}
                  onKeyDown={(e) => { if (e.key === "Enter" && !isBusy) handleStart(); }}
                />
                <Button
                  onClick={handleStart}
                  disabled={
                    isBusy ||
                    !!carrierMismatch ||
                    !form.name.trim() ||
                    form.birthdate.length !== 6 ||
                    form.phone.length < 10 ||
                    !getAuthHeaders()
                  }
                >
                  {isBusy && <Loader2 className="h-4 w-4 animate-spin mr-2" />}
                  인증번호 받기
                </Button>
              </div>
            </div>
          </div>

          {phase.kind === "error" && (
            <div className="rounded-md border border-destructive/30 bg-destructive/5 px-4 py-3 text-sm text-destructive">
              {phase.message}
            </div>
          )}
        </div>
      )}

      <CarrierResultViews
        phase={phase}
        otp={otp}
        setOtp={setOtp}
        shot={shot}
        reset={reset}
        confirmOtp={confirmOtp}
        portalLabel="KT 포털"
        formName={form.name}
        formPhone={form.phone}
        formCarrierLabel={carrierLabel}
      />
    </div>
  );
}

// ---------------------------------------------------------------------------
// LguCarrierSubPanel — LGU+ 전용 패널 (pre-filled defaults)
// ---------------------------------------------------------------------------
function LguCarrierSubPanel({ getAuthHeaders }: { getAuthHeaders: () => Record<string, string> | null }) {
  const [form, setForm] = useState({
    name: "강희승",
    gender: "남성" as "남성" | "여성",
    birthdateDisplay: "19760201",  // YYYYMMDD — converted to YYMMDD before sending
    carrier: "lgu_mvno" as CarrierCode,
    phone: "01044309113",
  });
  const [carrierMismatch, setCarrierMismatch] = useState<string | null>(null);

  const { phase, otp, setOtp, shot, reset, startVerify, confirmOtp } = useCarrierFlow(getAuthHeaders);

  const isBusy =
    phase.kind === "requesting" ||
    phase.kind === "waiting_automation" ||
    phase.kind === "confirming";

  /** genderDigit: 남성 + pre-2000 birth → "1", 여성 + pre-2000 → "2", etc. */
  const resolveGenderDigit = (): string => {
    const yy = parseInt(form.birthdateDisplay.slice(0, 2), 10);
    const isPost2000 = yy < 30 && form.birthdateDisplay.length === 8
      ? parseInt(form.birthdateDisplay.slice(0, 4), 10) >= 2000
      : false;
    if (form.gender === "남성") return isPost2000 ? "3" : "1";
    return isPost2000 ? "4" : "2";
  };

  const handleStart = () => {
    if (carrierMismatch) return;
    const digits = form.birthdateDisplay.replace(/[^0-9]/g, "");
    const birthdate = toYYMMDD(digits);
    void startVerify({
      name: form.name.trim(),
      birthdate,
      genderDigit: resolveGenderDigit(),
      carrier: form.carrier,
      phone: form.phone.trim(),
      portal: "lgu",
    });
  };

  const carrierLabel = LGU_CARRIER_OPTIONS.find((o) => o.value === form.carrier)?.label ?? form.carrier;

  return (
    <div className="space-y-5">
      {(phase.kind === "idle" || phase.kind === "error") && (
        <div className="space-y-4">
          <div className="rounded-md bg-purple-500/5 border border-purple-500/20 px-4 py-3 text-sm text-purple-700 dark:text-purple-300">
            LG U+ 계정 포털 (account.lguplus.com) 회원가입 플로우를 통해 본인인증을 진행합니다.
            모바일 뷰로 접속 후 SMS 인증하기 클릭 → 다음 페이지 이동 시 성공입니다.
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            {/* 이름 */}
            <div className="space-y-1.5">
              <label className="text-xs font-medium text-muted-foreground">이름</label>
              <Input
                placeholder="강희승"
                value={form.name}
                onChange={(e) => setForm((f) => ({ ...f, name: e.target.value }))}
                disabled={isBusy}
              />
            </div>

            {/* 성별 */}
            <div className="space-y-1.5">
              <label className="text-xs font-medium text-muted-foreground">성별</label>
              <div className="flex gap-2">
                {(["남성", "여성"] as const).map((g) => (
                  <button
                    key={g}
                    type="button"
                    onClick={() => setForm((f) => ({ ...f, gender: g }))}
                    disabled={isBusy}
                    className={`flex-1 rounded-md border px-3 py-2 text-sm font-medium transition-colors ${
                      form.gender === g
                        ? "border-primary bg-primary text-primary-foreground"
                        : "border-input bg-background text-foreground hover:bg-muted"
                    } disabled:opacity-50`}
                  >
                    {g}
                  </button>
                ))}
              </div>
            </div>

            {/* 내국인 (항상 내국인 — 표시 전용) */}
            <div className="space-y-1.5">
              <label className="text-xs font-medium text-muted-foreground">국적</label>
              <div className="flex gap-2">
                <div className="flex-1 rounded-md border border-primary bg-primary/10 px-3 py-2 text-sm font-medium text-primary text-center">
                  내국인
                </div>
                <div className="flex-1 rounded-md border border-input bg-muted/30 px-3 py-2 text-sm text-muted-foreground text-center cursor-not-allowed">
                  외국인
                </div>
              </div>
            </div>

            {/* 생년월일 YYYYMMDD */}
            <div className="space-y-1.5">
              <label className="text-xs font-medium text-muted-foreground">
                생년월일 <span className="text-muted-foreground/60">(YYYYMMDD, 8자리)</span>
              </label>
              <Input
                placeholder="19760201"
                value={form.birthdateDisplay}
                onChange={(e) =>
                  setForm((f) => ({
                    ...f,
                    birthdateDisplay: e.target.value.replace(/[^0-9]/g, "").slice(0, 8),
                  }))
                }
                maxLength={8}
                className="font-mono"
                disabled={isBusy}
              />
            </div>

            {/* 통신사 */}
            <div className="space-y-1.5">
              <label className="text-xs font-medium text-muted-foreground">통신사</label>
              <div className="relative">
                <select
                  value={form.carrier}
                  onChange={(e) => {
                    const { code, mismatch } = validateCarrierSelect(
                      e.target.value,
                      e.target.selectedOptions[0]?.text ?? "",
                      LGU_CARRIER_OPTIONS,
                    );
                    setCarrierMismatch(mismatch);
                    setForm((f) => ({ ...f, carrier: code as CarrierCode }));
                  }}
                  disabled={isBusy}
                  className={`w-full appearance-none rounded-md border bg-background px-3 py-2 text-sm pr-8 focus:outline-none focus:ring-2 focus:ring-ring ${carrierMismatch ? "border-destructive" : "border-input"}`}
                >
                  {LGU_CARRIER_OPTIONS.map((o) => (
                    <option key={o.value} value={o.value}>{o.label}</option>
                  ))}
                </select>
                <ChevronDown className="pointer-events-none absolute right-2.5 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
              </div>
              {carrierMismatch && (
                <p className="text-xs text-destructive mt-1">{carrierMismatch}</p>
              )}
            </div>

            {/* 휴대폰 번호 */}
            <div className="space-y-1.5 sm:col-span-2">
              <label className="text-xs font-medium text-muted-foreground">휴대폰 번호</label>
              <div className="flex gap-2">
                <Input
                  type="tel"
                  placeholder="01044309113"
                  value={form.phone}
                  onChange={(e) =>
                    setForm((f) => ({ ...f, phone: e.target.value.replace(/[^0-9]/g, "").slice(0, 11) }))
                  }
                  maxLength={11}
                  className="max-w-xs font-mono"
                  disabled={isBusy}
                  onKeyDown={(e) => { if (e.key === "Enter" && !isBusy) handleStart(); }}
                />
                <Button
                  onClick={handleStart}
                  disabled={
                    isBusy ||
                    !!carrierMismatch ||
                    !form.name.trim() ||
                    form.birthdateDisplay.replace(/[^0-9]/g, "").length < 6 ||
                    form.phone.length < 10 ||
                    !getAuthHeaders()
                  }
                >
                  {isBusy && <Loader2 className="h-4 w-4 animate-spin mr-2" />}
                  SMS 인증하기
                </Button>
              </div>
            </div>
          </div>

          {phase.kind === "error" && (
            <div className="rounded-md border border-destructive/30 bg-destructive/5 px-4 py-3 text-sm text-destructive">
              {phase.message}
            </div>
          )}
        </div>
      )}

      <CarrierResultViews
        phase={phase}
        otp={otp}
        setOtp={setOtp}
        shot={shot}
        reset={reset}
        confirmOtp={confirmOtp}
        portalLabel="LGU+ 포털"
        formName={form.name}
        formPhone={form.phone}
        formCarrierLabel={carrierLabel}
      />
    </div>
  );
}

// ---------------------------------------------------------------------------
// SktCarrierSubPanel — SKT mpost 전용 패널
// ---------------------------------------------------------------------------
function SktCarrierSubPanel({ getAuthHeaders }: { getAuthHeaders: () => Record<string, string> | null }) {
  const [form, setForm] = useState({
    name: "강희승",
    gender: "남성" as "남성" | "여성",
    birthdateDisplay: "19760201",
    carrier: "skt" as CarrierCode,
    phone: "01038239113",
  });
  const [carrierMismatch, setCarrierMismatch] = useState<string | null>(null);

  const { phase, otp, setOtp, shot, reset, startVerify, confirmOtp } = useCarrierFlow(getAuthHeaders);

  const isBusy =
    phase.kind === "requesting" ||
    phase.kind === "waiting_automation" ||
    phase.kind === "confirming";

  const resolveGenderDigit = (): string => {
    const isPost2000 = form.birthdateDisplay.length === 8
      ? parseInt(form.birthdateDisplay.slice(0, 4), 10) >= 2000
      : false;
    if (form.gender === "남성") return isPost2000 ? "3" : "1";
    return isPost2000 ? "4" : "2";
  };

  const handleStart = () => {
    if (carrierMismatch) return;
    const digits = form.birthdateDisplay.replace(/[^0-9]/g, "");
    const birthdate = toYYMMDD(digits);
    void startVerify({
      name: form.name.trim(),
      birthdate,
      genderDigit: resolveGenderDigit(),
      carrier: form.carrier,
      phone: form.phone.trim(),
      portal: "skt",
    });
  };

  const carrierLabel = SKT_CARRIER_OPTIONS.find((o) => o.value === form.carrier)?.label ?? form.carrier;

  return (
    <div className="space-y-5">
      {(phase.kind === "idle" || phase.kind === "error") && (
        <div className="space-y-4">
          <div className="rounded-md bg-blue-500/5 border border-blue-500/20 px-4 py-3 text-sm text-blue-700 dark:text-blue-300">
            SKT 공인알림문자 포털 (mpost.sktelecom.com) — 성명·생년월일·캡차 입력 후 SMS 발송합니다.
            캡차는 GROQ Vision AI가 자동으로 해결합니다.
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            {/* 이름 */}
            <div className="space-y-1.5">
              <label className="text-xs font-medium text-muted-foreground">이름</label>
              <Input
                placeholder="홍길동"
                value={form.name}
                onChange={(e) => setForm((f) => ({ ...f, name: e.target.value }))}
                disabled={isBusy}
              />
            </div>

            {/* 성별 */}
            <div className="space-y-1.5">
              <label className="text-xs font-medium text-muted-foreground">성별</label>
              <div className="flex gap-2">
                {(["남성", "여성"] as const).map((g) => (
                  <button
                    key={g}
                    type="button"
                    onClick={() => setForm((f) => ({ ...f, gender: g }))}
                    disabled={isBusy}
                    className={`flex-1 rounded-md border px-3 py-2 text-sm font-medium transition-colors ${
                      form.gender === g
                        ? "border-primary bg-primary text-primary-foreground"
                        : "border-input bg-background text-foreground hover:bg-muted"
                    } disabled:opacity-50`}
                  >
                    {g}
                  </button>
                ))}
              </div>
            </div>

            {/* 내/외국인 (내국인 고정) */}
            <div className="space-y-1.5">
              <label className="text-xs font-medium text-muted-foreground">내/외국인</label>
              <div className="flex gap-2">
                <div className="flex-1 rounded-md border border-primary bg-primary/10 px-3 py-2 text-sm font-medium text-primary text-center">
                  내국인
                </div>
                <div className="flex-1 rounded-md border border-input bg-muted/30 px-3 py-2 text-sm text-muted-foreground text-center cursor-not-allowed">
                  외국인
                </div>
              </div>
            </div>

            {/* 생년월일 YYYYMMDD */}
            <div className="space-y-1.5">
              <label className="text-xs font-medium text-muted-foreground">
                생년월일 <span className="text-muted-foreground/60">(YYYYMMDD, 8자리)</span>
              </label>
              <Input
                placeholder="19760201"
                value={form.birthdateDisplay}
                onChange={(e) =>
                  setForm((f) => ({
                    ...f,
                    birthdateDisplay: e.target.value.replace(/[^0-9]/g, "").slice(0, 8),
                  }))
                }
                maxLength={8}
                className="font-mono"
                disabled={isBusy}
              />
            </div>

            {/* 통신사 */}
            <div className="space-y-1.5">
              <label className="text-xs font-medium text-muted-foreground">통신사</label>
              <div className="relative">
                <select
                  value={form.carrier}
                  onChange={(e) => {
                    const { code, mismatch } = validateCarrierSelect(
                      e.target.value,
                      e.target.selectedOptions[0]?.text ?? "",
                      SKT_CARRIER_OPTIONS,
                    );
                    setCarrierMismatch(mismatch);
                    setForm((f) => ({ ...f, carrier: code as CarrierCode }));
                  }}
                  disabled={isBusy}
                  className={`w-full appearance-none rounded-md border bg-background px-3 py-2 text-sm pr-8 focus:outline-none focus:ring-2 focus:ring-ring ${carrierMismatch ? "border-destructive" : "border-input"}`}
                >
                  {SKT_CARRIER_OPTIONS.map((o) => (
                    <option key={o.value} value={o.value}>{o.label}</option>
                  ))}
                </select>
                <ChevronDown className="pointer-events-none absolute right-2.5 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
              </div>
              {carrierMismatch && (
                <p className="text-xs text-destructive mt-1">{carrierMismatch}</p>
              )}
            </div>

            {/* 휴대폰 번호 */}
            <div className="space-y-1.5 sm:col-span-2">
              <label className="text-xs font-medium text-muted-foreground">휴대폰 번호 (SKT)</label>
              <div className="flex gap-2">
                <Input
                  type="tel"
                  placeholder="01012345678"
                  value={form.phone}
                  onChange={(e) =>
                    setForm((f) => ({ ...f, phone: e.target.value.replace(/[^0-9]/g, "").slice(0, 11) }))
                  }
                  maxLength={11}
                  className="max-w-xs font-mono"
                  disabled={isBusy}
                  onKeyDown={(e) => { if (e.key === "Enter" && !isBusy) handleStart(); }}
                />
                <Button
                  onClick={handleStart}
                  disabled={
                    isBusy ||
                    !!carrierMismatch ||
                    !form.name.trim() ||
                    form.birthdateDisplay.replace(/[^0-9]/g, "").length < 8 ||
                    form.phone.length < 10 ||
                    !getAuthHeaders()
                  }
                >
                  {isBusy && <Loader2 className="h-4 w-4 animate-spin mr-2" />}
                  SMS 인증하기
                </Button>
              </div>
            </div>
          </div>

          {phase.kind === "error" && (
            <div className="rounded-md border border-destructive/30 bg-destructive/5 px-4 py-3 text-sm text-destructive">
              {phase.message}
            </div>
          )}
        </div>
      )}

      <CarrierResultViews
        phase={phase}
        otp={otp}
        setOtp={setOtp}
        shot={shot}
        reset={reset}
        confirmOtp={confirmOtp}
        portalLabel="SKT 포털"
        formName={form.name}
        formPhone={form.phone}
        formCarrierLabel={carrierLabel}
        waitingMessage="SKT 인증을 통해 인증번호를 요청하고 있습니다."
      />
    </div>
  );
}

// ---------------------------------------------------------------------------
// CarrierTestPanel — 통합 / KT / LG U+ / SKT 서브탭 래퍼
// ---------------------------------------------------------------------------
function CarrierTestPanel({ getAuthHeaders }: { getAuthHeaders: () => Record<string, string> | null }) {
  const [subTab, setSubTab] = useState<CarrierSubTab>("auto");

  const SUB_TABS: { id: CarrierSubTab; label: string; activeClass: string }[] = [
    { id: "auto", label: "통합 (자동)",  activeClass: "bg-primary border-primary text-primary-foreground" },
    { id: "kt",   label: "KT 포털",     activeClass: "bg-red-500 border-red-500 text-white" },
    { id: "lgu",  label: "LGU+ 포털",   activeClass: "bg-purple-600 border-purple-600 text-white" },
    { id: "skt",  label: "SKT 포털",    activeClass: "bg-blue-500 border-blue-500 text-white" },
  ];

  return (
    <div className="space-y-4">
      {/* 서브탭 */}
      <div className="flex flex-wrap gap-1.5">
        {SUB_TABS.map((t) => (
          <button
            key={t.id}
            onClick={() => setSubTab(t.id)}
            className={`px-4 py-2 rounded-md text-sm font-semibold border transition-colors ${
              subTab === t.id
                ? t.activeClass
                : "border-border text-muted-foreground hover:text-foreground hover:bg-muted bg-background"
            }`}
          >
            {t.label}
          </button>
        ))}
      </div>

      {/* 패널 */}
      {subTab === "auto" && <AutoCarrierSubPanel getAuthHeaders={getAuthHeaders} />}
      {subTab === "kt"   && <KtCarrierSubPanel   getAuthHeaders={getAuthHeaders} />}
      {subTab === "lgu"  && <LguCarrierSubPanel  getAuthHeaders={getAuthHeaders} />}
      {subTab === "skt"  && <SktCarrierSubPanel  getAuthHeaders={getAuthHeaders} />}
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
  getAuthHeaders,
}: {
  apiKeys: ApiKey[];
  selectedKeyId: string;
  onKeyChange: (id: string) => void;
  getAuthHeaders: () => Record<string, string> | null;
}) {
  const [phone, setPhone] = useState("");
  const [phase, setPhase] = useState<PanelPhase>({ kind: "idle" });
  const pollRef = useRef<ReturnType<typeof setInterval> | null>(null);

  const stopPolling = useCallback(() => {
    if (pollRef.current) { clearInterval(pollRef.current); pollRef.current = null; }
  }, []);

  useEffect(() => () => stopPolling(), [stopPolling]);

  const handleReset = useCallback(() => {
    stopPolling();
    setPhase({ kind: "idle" });
  }, [stopPolling]);

  const startVerify = useCallback(async () => {
    const authHeaders = getAuthHeaders();
    if (!authHeaders) return;
    stopPolling();
    setPhase({ kind: "requesting" });

    try {
      const res = await smsVerifyRequest({ phone }, { headers: authHeaders });
      const expiresAt = new Date(res.expiresAt);

      setPhase({
        kind: "polling",
        sessionId: res.sessionId,
        expiresAt,
        smsInfo: { otp: res.otp, targetPhone: res.targetPhone, message: res.message },
      });

      pollRef.current = setInterval(async () => {
        try {
          const status = await smsVerifyStatus(res.sessionId, { headers: authHeaders });
          const effectiveStatus =
            status.status === "pending" && new Date() > expiresAt ? "expired" : status.status;

          if (effectiveStatus === "verified") {
            stopPolling();
            setPhase({ kind: "verified", phone: status.phone, verifiedAt: status.verifiedAt ?? new Date().toISOString() });
          } else if (effectiveStatus === "expired") {
            stopPolling();
            setPhase({ kind: "expired" });
          } else if (effectiveStatus === "failed") {
            stopPolling();
            setPhase({
              kind: "error",
              message: status.error === "WEB_SENDER"
                ? "핸드폰에서 보낸 문자가 아닙니다. Web발신 문자는 인증에 사용할 수 없습니다."
                : "인증에 실패했습니다.",
            });
          }
        } catch { /* transient */ }
      }, 2000);
    } catch (err: unknown) {
      setPhase({ kind: "error", message: err instanceof Error ? err.message : "알 수 없는 오류" });
    }
  }, [phone, getAuthHeaders, stopPolling]);

  const isBusy = phase.kind === "requesting" || phase.kind === "polling";

  return (
    <div className="space-y-5">
      {(phase.kind === "idle" || phase.kind === "error") && (
        <div className="space-y-3">
          <PhoneInput value={phone} onChange={setPhone} onSubmit={() => void startVerify()} disabled={isBusy || !getAuthHeaders()} />
          {phase.kind === "error" && <p className="text-sm text-destructive">{phase.message}</p>}
        </div>
      )}

      {phase.kind === "polling" && phase.smsInfo && (
        <div className="rounded-lg border border-border bg-muted/30 p-4 space-y-4">
          <div className="flex items-center justify-between">
            <StatusBadge phase={phase} expiresAt={phase.expiresAt} />
          </div>
          <div className="space-y-1">
            <p className="text-xs font-medium text-muted-foreground uppercase tracking-wide">인증번호 (사용자에게 표시)</p>
            <div className="flex items-center gap-2">
              <span className="font-mono text-3xl font-bold tracking-[0.3em] text-foreground">{phase.smsInfo.otp}</span>
              <CopyButton text={phase.smsInfo.otp} />
            </div>
          </div>
          <div className="rounded-md bg-background border border-border p-3 space-y-2.5">
            <p className="text-xs text-muted-foreground font-medium">발송 방법</p>
            <div className="space-y-2 text-sm">
              <div className="flex items-start gap-2">
                <span className="flex-shrink-0 flex h-5 w-5 items-center justify-center rounded-full bg-primary text-primary-foreground text-[10px] font-bold mt-0.5">1</span>
                <p className="text-foreground">문자 앱을 실행합니다.</p>
              </div>
              <div className="flex items-start gap-2">
                <span className="flex-shrink-0 flex h-5 w-5 items-center justify-center rounded-full bg-primary text-primary-foreground text-[10px] font-bold mt-0.5">2</span>
                <div className="flex-1 space-y-1">
                  <p className="text-foreground">받는 번호를 입력합니다.</p>
                  <div className="flex items-center gap-2">
                    <span className="font-mono text-2xl font-extrabold tracking-wide text-primary">
                      {formatPhoneDisplay(phase.smsInfo.targetPhone)}
                    </span>
                    <CopyButton text={phase.smsInfo.targetPhone} />
                  </div>
                </div>
              </div>
              <div className="flex items-start gap-2">
                <span className="flex-shrink-0 flex h-5 w-5 items-center justify-center rounded-full bg-primary text-primary-foreground text-[10px] font-bold mt-0.5">3</span>
                <p className="text-foreground">
                  인증번호{" "}
                  <span className="font-mono font-semibold text-foreground bg-muted px-1.5 py-0.5 rounded">{phase.smsInfo.otp}</span>
                  {" "}로 발송하세요.
                </p>
              </div>
            </div>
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
            <p><span className="text-muted-foreground">전화번호:</span> <span className="font-mono font-medium">{phase.phone}</span></p>
            <p><span className="text-muted-foreground">인증 시각:</span> <span className="font-mono">{new Date(phase.verifiedAt).toLocaleTimeString("ko-KR")}</span></p>
          </div>
          <Button variant="outline" size="sm" onClick={handleReset} className="gap-1.5">
            <RefreshCw className="h-3.5 w-3.5" />다시 테스트
          </Button>
        </div>
      )}

      {phase.kind === "expired" && (
        <div className="rounded-lg border border-destructive/30 bg-destructive/5 p-4 space-y-3">
          <StatusBadge phase={phase} />
          <p className="text-sm text-muted-foreground">세션이 만료되었습니다.</p>
          <Button variant="outline" size="sm" onClick={handleReset} className="gap-1.5">
            <RefreshCw className="h-3.5 w-3.5" />다시 시도
          </Button>
        </div>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// EmailTestPanel
// ---------------------------------------------------------------------------
const EMAIL_CARRIER_OPTIONS = [
  { value: "skt", label: "SK", domain: "vmms.nate.com" },
  { value: "kt",  label: "KT", domain: "mms.kt.co.kr" },
  { value: "lgu", label: "LG U+", domain: "mmsmail.uplus.co.kr" },
] as const;

function EmailTestPanel({
  apiKeys,
  selectedKeyId,
  onKeyChange,
  getAuthHeaders,
}: {
  apiKeys: ApiKey[];
  selectedKeyId: string;
  onKeyChange: (id: string) => void;
  getAuthHeaders: () => Record<string, string> | null;
}) {
  const [phone, setPhone] = useState("");
  const [carrier, setCarrier] = useState<"skt" | "kt" | "lgu">("skt");
  const [phase, setPhase] = useState<PanelPhase>({ kind: "idle" });
  const pollRef = useRef<ReturnType<typeof setInterval> | null>(null);

  const stopPolling = useCallback(() => {
    if (pollRef.current) { clearInterval(pollRef.current); pollRef.current = null; }
  }, []);

  useEffect(() => () => stopPolling(), [stopPolling]);

  const handleReset = useCallback(() => {
    stopPolling();
    setPhase({ kind: "idle" });
  }, [stopPolling]);

  const startVerify = useCallback(async () => {
    const authHeaders = getAuthHeaders();
    if (!authHeaders) return;
    stopPolling();
    setPhase({ kind: "requesting" });

    try {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const res = await (emailVerifyRequest as any)({ phone, carrier }, { headers: authHeaders });
      const expiresAt = new Date(res.expiresAt);

      setPhase({
        kind: "polling",
        sessionId: res.sessionId,
        expiresAt,
        emailInfo: {
          targetEmail: res.targetEmail,
          code: res.code ?? "",
          exampleSender: res.exampleSender ?? "",
        },
      });

      pollRef.current = setInterval(async () => {
        try {
          const status = await emailVerifyStatus(res.sessionId, { headers: authHeaders });
          const effectiveStatus =
            status.status === "pending" && new Date() > expiresAt ? "expired" : status.status;

          if (effectiveStatus === "verified") {
            stopPolling();
            setPhase({ kind: "verified", phone: status.phone, carrier: status.carrier ?? undefined, verifiedAt: status.verifiedAt ?? new Date().toISOString() });
          } else if (effectiveStatus === "expired") {
            stopPolling();
            setPhase({ kind: "expired" });
          } else {
            // pending — lastError 업데이트 (코드 불일치 등)
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            const lastError = (status as any).lastError ?? null;
            setPhase((prev) =>
              prev.kind === "polling" ? { ...prev, lastError } : prev,
            );
          }
        } catch { /* transient */ }
      }, 2000);
    } catch (err: unknown) {
      setPhase({ kind: "error", message: err instanceof Error ? err.message : "알 수 없는 오류" });
    }
  }, [phone, carrier, getAuthHeaders, stopPolling]);

  const isBusy = phase.kind === "requesting" || phase.kind === "polling";

  return (
    <div className="space-y-5">
      {(phase.kind === "idle" || phase.kind === "error") && (
        <div className="space-y-3">
          {/* 통신사 선택 */}
          <div className="space-y-1.5">
            <p className="text-xs font-medium text-muted-foreground">통신사 선택</p>
            <div className="flex gap-2">
              {EMAIL_CARRIER_OPTIONS.map((opt) => (
                <button
                  key={opt.value}
                  type="button"
                  onClick={() => setCarrier(opt.value)}
                  disabled={isBusy}
                  className={[
                    "flex-1 rounded-md border py-1.5 text-sm font-medium transition-colors",
                    carrier === opt.value
                      ? "border-primary bg-primary text-primary-foreground"
                      : "border-border bg-background text-foreground hover:bg-muted",
                    isBusy ? "opacity-50 cursor-not-allowed" : "cursor-pointer",
                  ].join(" ")}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          </div>
          <PhoneInput value={phone} onChange={setPhone} onSubmit={() => void startVerify()} disabled={isBusy || !getAuthHeaders()} />
          {phase.kind === "error" && <p className="text-sm text-destructive">{phase.message}</p>}
        </div>
      )}

      {phase.kind === "polling" && phase.emailInfo && (
        <div className="rounded-lg border border-border bg-muted/30 p-4 space-y-4">
          <StatusBadge phase={phase} expiresAt={phase.expiresAt} />

          {/* 인증코드 */}
          <div className="rounded-md bg-primary/5 border border-primary/20 p-3 text-center space-y-1">
            <p className="text-xs font-medium text-muted-foreground uppercase tracking-wide">문자 본문에 입력할 인증코드</p>
            <div className="flex items-center justify-center gap-3">
              <span className="font-mono text-3xl font-bold text-primary tracking-widest">{phase.emailInfo.code}</span>
              <CopyButton text={phase.emailInfo.code} />
            </div>
          </div>

          {/* 발송 안내 */}
          <div className="rounded-md bg-background border border-border p-3 space-y-3">
            <div className="flex items-start gap-2">
              <span className="flex-shrink-0 flex h-5 w-5 items-center justify-center rounded-full bg-primary text-primary-foreground text-[10px] font-bold mt-0.5">1</span>
              <p className="text-sm text-foreground">
                스마트폰에서 <span className="font-semibold">문자 앱(SMS/MMS)</span>을 실행해 주세요.
              </p>
            </div>
            <div className="flex items-start gap-2">
              <span className="flex-shrink-0 flex h-5 w-5 items-center justify-center rounded-full bg-primary text-primary-foreground text-[10px] font-bold mt-0.5">2</span>
              <div className="text-sm text-foreground space-y-2 flex-1">
                <div className="space-y-1">
                  <p>수신자를</p>
                  <span className="block break-all font-mono text-2xl font-extrabold tracking-wide text-primary">
                    {phase.emailInfo.targetEmail}
                  </span>
                  <p>으로 입력하고,</p>
                </div>
                <div className="flex items-center gap-2">
                  <p>내용에{" "}</p>
                  <span className="font-mono font-bold text-primary bg-primary/10 px-2 py-0.5 rounded">{phase.emailInfo.code}</span>
                  <p>입력 후 전송하세요.</p>
                </div>
              </div>
            </div>
            <div className="flex items-start gap-2">
              <span className="flex-shrink-0 flex h-5 w-5 items-center justify-center rounded-full bg-primary text-primary-foreground text-[10px] font-bold mt-0.5">3</span>
              <p className="text-sm text-foreground">
                자동으로 이메일이 발송됩니다.<br />
                <span className="text-xs text-muted-foreground">예상 발신 주소: {phase.emailInfo.exampleSender}</span>
              </p>
            </div>
          </div>

          {phase.lastError === "wrong_code" && (
            <div className="rounded-md border border-destructive/40 bg-destructive/5 px-3 py-2 flex items-start gap-2">
              <span className="text-destructive text-base leading-none mt-0.5">⚠️</span>
              <div className="text-sm">
                <p className="font-medium text-destructive">코드가 틀렸습니다.</p>
                <p className="text-muted-foreground mt-0.5">위에 표시된 <span className="font-mono font-bold text-primary">{phase.emailInfo?.code}</span> 를 문자 본문에 입력 후 다시 전송해 주세요.</p>
              </div>
            </div>
          )}

          <div className="flex items-center gap-2 text-xs text-muted-foreground">
            <Loader2 className="h-3 w-3 animate-spin flex-shrink-0" />
            수신 대기 중 (2초 간격으로 확인)...
          </div>
        </div>
      )}

      {phase.kind === "verified" && (
        <div className="rounded-lg border border-green-500/30 bg-green-500/5 p-4 space-y-3">
          <StatusBadge phase={phase} />
          <div className="space-y-1 text-sm">
            <p><span className="text-muted-foreground">전화번호:</span> <span className="font-mono font-medium">{phase.phone}</span></p>
            {phase.carrier && (
              <p><span className="text-muted-foreground">통신사:</span> <span className="font-mono font-medium uppercase">{phase.carrier}</span></p>
            )}
            <p><span className="text-muted-foreground">인증 시각:</span> <span className="font-mono">{new Date(phase.verifiedAt).toLocaleTimeString("ko-KR")}</span></p>
          </div>
          <Button variant="outline" size="sm" onClick={handleReset} className="gap-1.5">
            <RefreshCw className="h-3.5 w-3.5" />다시 테스트
          </Button>
        </div>
      )}

      {phase.kind === "expired" && (
        <div className="rounded-lg border border-destructive/30 bg-destructive/5 p-4 space-y-3">
          <StatusBadge phase={phase} />
          <p className="text-sm text-muted-foreground">세션이 만료되었습니다.</p>
          <Button variant="outline" size="sm" onClick={handleReset} className="gap-1.5">
            <RefreshCw className="h-3.5 w-3.5" />다시 시도
          </Button>
        </div>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// IdCardTestPanel — 주민등록증 진위확인 (금융인증서)
// ---------------------------------------------------------------------------
function IdCardTestPanel({
  getAuthHeaders,
  isAdmin,
}: {
  getAuthHeaders: () => Record<string, string> | null;
  isAdmin: boolean;
}) {
  const [name, setName]           = useState("김민수");
  const [rrnFront, setRrnFront]   = useState("850101");
  const [rrnBack, setRrnBack]     = useState("");
  const [issueDate, setIssueDate] = useState("20151201");
  const [phase, setPhase]         = useState<IdCardPhase>({ kind: "idle" });
  const [shot, setShot]           = useState<{ image: string | null; step: string | null; done: boolean }>({ image: null, step: null, done: false });
  const pollRef    = useRef<ReturnType<typeof setInterval> | null>(null);
  const shotRef    = useRef<ReturnType<typeof setInterval> | null>(null);

  // 인증서 최초 등록(setup) 상태
  const [setupInfo, setSetupInfo]   = useState<IdCardSetupInfo | null>(null);
  const [setupPhase, setSetupPhase] = useState<IdCardSetupPhase>({ kind: "idle" });
  const [otp, setOtp]               = useState("");

  const stopPolling = useCallback(() => {
    if (pollRef.current) { clearInterval(pollRef.current); pollRef.current = null; }
  }, []);

  const stopShotPolling = useCallback(() => {
    if (shotRef.current) { clearInterval(shotRef.current); shotRef.current = null; }
  }, []);

  const startShotPolling = useCallback(
    (sessionId: string, authHeaders: Record<string, string>) => {
      stopShotPolling();
      const poll = async () => {
        try {
          const data = await apiFetch<{ image: string | null; step: string | null; done: boolean }>(
            `/api/v1/verify/id-card/screenshot/${sessionId}`,
            { headers: authHeaders },
          );
          setShot({ image: data.image, step: data.step, done: data.done });
          if (data.done) stopShotPolling();
        } catch { /* transient */ }
      };
      void poll();
      shotRef.current = setInterval(() => void poll(), 1200);
    },
    [stopShotPolling],
  );

  useEffect(() => () => { stopPolling(); stopShotPolling(); }, [stopPolling, stopShotPolling]);

  const handleReset = useCallback(() => {
    stopPolling();
    stopShotPolling();
    setShot({ image: null, step: null, done: false });
    setPhase({ kind: "idle" });
  }, [stopPolling, stopShotPolling]);

  // ── 인증서 등록(setup) ────────────────────────────────────────────────
  const refreshSetupStatus = useCallback(async () => {
    if (!isAdmin) return;
    const authHeaders = getAuthHeaders();
    if (!authHeaders) return;
    try {
      const info = await apiFetch<IdCardSetupInfo>(
        `${getBaseUrl()}/v1/verify/id-card/setup/status`,
        { headers: authHeaders },
      );
      setSetupInfo(info);
      // 이미 진행 중인 세션이 있으면 OTP 입력 단계로
      setSetupPhase((prev) =>
        prev.kind === "idle" && info.sessionActive ? { kind: "awaiting_otp" } : prev,
      );
    } catch { /* 인증 안됐거나 일시 오류 — 조용히 무시 */ }
  }, [getAuthHeaders, isAdmin]);

  useEffect(() => { void refreshSetupStatus(); }, [refreshSetupStatus]);

  const startSetup = useCallback(async () => {
    const authHeaders = getAuthHeaders();
    if (!authHeaders) return;
    setOtp("");
    setSetupPhase({ kind: "requesting" });
    try {
      const data = await apiFetch<{ status: string; phone: string | null; message: string }>(
        `${getBaseUrl()}/v1/verify/id-card/setup/request`,
        { method: "POST", headers: { ...authHeaders, "Content-Type": "application/json" } },
      );
      if (data.phone) setSetupInfo((prev) => (prev ? { ...prev, phone: data.phone } : prev));
      if (data.status === "already_setup") {
        setSetupInfo((prev) => (prev ? { ...prev, isSetup: true } : prev));
        setSetupPhase({ kind: "complete" });
      } else {
        // awaiting_sms
        setSetupPhase({ kind: "awaiting_otp" });
      }
    } catch (err: unknown) {
      setSetupPhase({ kind: "error", message: err instanceof Error ? err.message : "등록 요청 실패" });
    }
  }, [getAuthHeaders]);

  const confirmSetup = useCallback(async () => {
    const authHeaders = getAuthHeaders();
    if (!authHeaders) return;
    setSetupPhase({ kind: "confirming" });
    try {
      await apiFetch<{ status: string; message: string }>(
        `${getBaseUrl()}/v1/verify/id-card/setup/confirm`,
        {
          method: "POST",
          headers: { ...authHeaders, "Content-Type": "application/json" },
          body: JSON.stringify({ code: otp.trim() }),
        },
      );
      setSetupInfo((prev) => (prev ? { ...prev, isSetup: true, sessionActive: false } : prev));
      setSetupPhase({ kind: "complete" });
    } catch (err: unknown) {
      setSetupPhase({ kind: "error", message: err instanceof Error ? err.message : "OTP 확인 실패" });
    }
  }, [getAuthHeaders, otp]);

  const retrySetup = useCallback(async () => {
    setOtp("");
    const authHeaders = getAuthHeaders();
    if (!authHeaders) { setSetupPhase({ kind: "idle" }); return; }
    try {
      const info = await apiFetch<IdCardSetupInfo>(
        `${getBaseUrl()}/v1/verify/id-card/setup/status`,
        { headers: authHeaders },
      );
      setSetupInfo(info);
      if (info.isSetup)            setSetupPhase({ kind: "complete" });
      else if (info.sessionActive) setSetupPhase({ kind: "awaiting_otp" });
      else                         setSetupPhase({ kind: "idle" });
    } catch {
      setSetupPhase({ kind: "idle" });
    }
  }, [getAuthHeaders]);

  const startVerify = useCallback(async () => {
    const authHeaders = getAuthHeaders();
    if (!authHeaders) return;
    stopPolling();
    setPhase({ kind: "requesting" });

    try {
      const res = await fetch(`${getBaseUrl()}/v1/verify/id-card/request`, {
        method: "POST",
        headers: { ...authHeaders, "Content-Type": "application/json" },
        body: JSON.stringify({ name, rrnFront, rrnBack, issueDate }),
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({ error: res.statusText })) as Record<string, string>;
        throw new Error(err.error ?? res.statusText);
      }
      const data = await res.json() as { sessionId: string; expiresAt: string };
      const expiresAt = new Date(data.expiresAt);

      setPhase({ kind: "polling", sessionId: data.sessionId, expiresAt, step: "처리 중..." });
      startShotPolling(data.sessionId, authHeaders);

      pollRef.current = setInterval(async () => {
        try {
          const authH = getAuthHeaders();
          if (!authH) return;
          const statusRes = await fetch(`${getBaseUrl()}/v1/verify/id-card/status/${data.sessionId}`, {
            headers: authH,
          });
          if (!statusRes.ok) return;
          const status = await statusRes.json() as {
            status: string; step?: string; name?: string;
            message?: string; error?: string; verifiedAt?: string;
          };
          const effectiveStatus =
            status.status === "pending" && new Date() > expiresAt ? "expired" : status.status;

          if (effectiveStatus === "verified") {
            stopPolling();
            setPhase({
              kind: "verified",
              name: status.name ?? name,
              message: status.message ?? "진위확인 완료",
              verifiedAt: status.verifiedAt ?? null,
            });
          } else if (effectiveStatus === "failed") {
            stopPolling();
            setPhase({ kind: "failed", error: status.error ?? status.message ?? "인증 실패" });
          } else if (effectiveStatus === "expired") {
            stopPolling();
            setPhase({ kind: "expired" });
          } else {
            setPhase((prev) =>
              prev.kind === "polling" ? { ...prev, step: status.step ?? "처리 중..." } : prev,
            );
          }
        } catch { /* transient */ }
      }, 3000);
    } catch (err: unknown) {
      setPhase({ kind: "error", message: err instanceof Error ? err.message : "알 수 없는 오류" });
    }
  }, [name, rrnFront, rrnBack, issueDate, getAuthHeaders, stopPolling]);

  const canSubmit = name.length >= 2 && rrnFront.length === 6 && rrnBack.length === 7 && issueDate.length === 8;
  const isBusy    = phase.kind === "requesting" || phase.kind === "polling";

  const isSharedCertMode = setupInfo?.method === "shared-cert";

  return (
    <div className="space-y-5">
      {/* 1단계 · 인증서 등록 / 공동인증서 모드 표시 — 관리자 전용 */}
      {isAdmin && (
      <div className="rounded-lg border border-border bg-muted/30 p-4 space-y-3">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Shield className="h-4 w-4 text-primary shrink-0" />
            <span className="text-sm font-semibold">
              {isSharedCertMode
                ? "1단계 · 인증서 방식"
                : <>1단계 · 금융인증서 등록 <span className="text-muted-foreground font-normal">(최초 1회)</span></>}
            </span>
          </div>
          {isSharedCertMode ? (
            <Badge className="bg-blue-500/15 text-blue-700 dark:text-blue-400 border-blue-500/30 gap-1">
              <CheckCircle2 className="h-3 w-3" />공동인증서 모드
            </Badge>
          ) : setupInfo?.isSetup ? (
            <Badge className="bg-green-500/15 text-green-700 dark:text-green-400 border-green-500/30 gap-1">
              <CheckCircle2 className="h-3 w-3" />등록됨
            </Badge>
          ) : (
            <Badge variant="outline" className="text-amber-700 dark:text-amber-400 border-amber-500/40">
              미등록
            </Badge>
          )}
        </div>

        {/* 공동인증서 모드 안내 */}
        {isSharedCertMode && (
          <div className="rounded-md bg-blue-500/8 border border-blue-500/20 p-3 text-xs text-blue-800 dark:text-blue-300 space-y-1">
            <p className="font-medium">공동인증서(.p12) 방식으로 동작 중</p>
            <p className="text-muted-foreground">매 요청마다 서버에 저장된 인증서 파일을 사용합니다. 별도 등록 단계가 필요 없습니다.</p>
            {setupInfo?.sharedCertAvailable ? (
              <p className="text-green-700 dark:text-green-400">✓ 인증서 파일 설정됨</p>
            ) : (
              <p className="text-amber-700 dark:text-amber-400">✗ CERT_P12_B64 미설정 — 관리자에게 문의하세요</p>
            )}
          </div>
        )}

        {/* 금융인증서 모드 — 등록 정보 표시 */}
        {!isSharedCertMode && setupInfo && (
          <div className="grid grid-cols-3 gap-2 text-xs">
            <div className="space-y-0.5">
              <p className="text-muted-foreground">성명</p>
              <p className="font-medium">{setupInfo.name ?? "미설정"}</p>
            </div>
            <div className="space-y-0.5">
              <p className="text-muted-foreground">생년월일</p>
              <p className="font-medium font-mono">{setupInfo.birthdate ?? "미설정"}</p>
            </div>
            <div className="space-y-0.5">
              <p className="text-muted-foreground">휴대폰 (문자 수신)</p>
              <p className="font-semibold font-mono text-primary">{setupInfo.phone ?? "미설정"}</p>
            </div>
          </div>
        )}

        {!isSharedCertMode && !setupInfo?.isSetup && setupPhase.kind !== "complete" && (
          <>
            {setupPhase.kind === "idle" && (
              <div className="flex gap-2">
                <Button
                  onClick={() => void startSetup()}
                  disabled={!getAuthHeaders()}
                  className="flex-1 gap-2"
                  size="sm"
                >
                  <CreditCard className="h-4 w-4" />등록 시작 (번호 입력 + 문자 발송)
                </Button>
                <Button
                  variant="outline"
                  size="icon"
                  title="VNC 실시간 뷰어 열기 (자동화 브라우저 화면)"
                  onClick={() => window.open(`${getBaseUrl()}/vnc`, "_blank")}
                  className="shrink-0"
                >
                  <Monitor className="h-4 w-4" />
                </Button>
              </div>
            )}

            {setupPhase.kind === "requesting" && (
              <div className="space-y-2">
                <div className="flex items-center gap-2 text-sm text-muted-foreground">
                  <Loader2 className="h-4 w-4 animate-spin shrink-0" />
                  브라우저에서 번호 입력 + 문자 발송 중... (최대 1분 소요)
                </div>
                <button
                  type="button"
                  onClick={() => window.open(`${getBaseUrl()}/vnc`, "_blank")}
                  className="inline-flex items-center gap-1.5 text-xs text-primary underline underline-offset-2"
                >
                  <Monitor className="h-3.5 w-3.5" />VNC 실시간 화면 보기
                </button>
              </div>
            )}

            {setupPhase.kind === "awaiting_otp" && (
              <div className="space-y-2">
                <p className="text-xs text-muted-foreground">
                  <span className="font-semibold font-mono text-foreground">{setupInfo?.phone ?? ""}</span>
                  {" "}으로 발송된 문자 인증번호를 입력하세요.
                </p>
                <div className="flex gap-2">
                  <Input
                    placeholder="인증번호"
                    value={otp}
                    onChange={(e) => setOtp(e.target.value.replace(/\D/g, "").slice(0, 8))}
                    maxLength={8}
                    inputMode="numeric"
                    className="font-mono"
                  />
                  <Button
                    onClick={() => void confirmSetup()}
                    disabled={otp.trim().length < 4}
                    size="sm"
                    className="gap-1.5 shrink-0"
                  >
                    <CheckCircle2 className="h-4 w-4" />확인
                  </Button>
                </div>
              </div>
            )}

            {setupPhase.kind === "confirming" && (
              <div className="flex items-center gap-2 text-sm text-muted-foreground">
                <Loader2 className="h-4 w-4 animate-spin shrink-0" />
                인증번호 + PIN 입력 중... (인증서 저장)
              </div>
            )}

            {setupPhase.kind === "error" && (
              <div className="space-y-2">
                <p className="text-sm text-destructive">{setupPhase.message}</p>
                <Button variant="outline" size="sm" onClick={() => void retrySetup()} className="gap-1.5">
                  <RefreshCw className="h-3.5 w-3.5" />다시 시도
                </Button>
              </div>
            )}
          </>
        )}

        {!isSharedCertMode && (setupInfo?.isSetup || setupPhase.kind === "complete") && (
          <div className="flex items-center gap-2 text-sm text-green-700 dark:text-green-400">
            <CheckCircle2 className="h-4 w-4 shrink-0" />
            인증서 등록 완료 — 아래에서 진위확인을 진행할 수 있습니다.
          </div>
        )}
      </div>
      )}

      {(phase.kind === "idle" || phase.kind === "error") && (
        <div className="space-y-3">
          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1.5">
              <p className="text-xs font-medium text-muted-foreground">성명</p>
              <Input
                placeholder="홍길동"
                value={name}
                onChange={(e) => setName(e.target.value)}
                maxLength={20}
                disabled={isBusy}
              />
            </div>
            <div className="space-y-1.5">
              <p className="text-xs font-medium text-muted-foreground">발급일자 (YYYYMMDD)</p>
              <Input
                placeholder="20151201"
                value={issueDate}
                onChange={(e) => setIssueDate(e.target.value.replace(/\D/g, "").slice(0, 8))}
                maxLength={8}
                className="font-mono"
                disabled={isBusy}
              />
            </div>
          </div>

          <div className="space-y-1.5">
            <p className="text-xs font-medium text-muted-foreground">주민등록번호</p>
            <div className="flex items-center gap-2">
              <Input
                placeholder="850101"
                value={rrnFront}
                onChange={(e) => setRrnFront(e.target.value.replace(/\D/g, "").slice(0, 6))}
                maxLength={6}
                className="font-mono text-center"
                disabled={isBusy}
              />
              <span className="text-muted-foreground font-bold shrink-0">―</span>
              <Input
                placeholder="1●●●●●●"
                value={rrnBack}
                onChange={(e) => setRrnBack(e.target.value.replace(/\D/g, "").slice(0, 7))}
                maxLength={7}
                type="password"
                className="font-mono text-center"
                disabled={isBusy}
              />
            </div>
          </div>

          {phase.kind === "error" && (
            <p className="text-sm text-destructive">{phase.message}</p>
          )}

          <div className="flex gap-2">
            <Button
              onClick={() => void startVerify()}
              disabled={!canSubmit || !getAuthHeaders() || isBusy}
              className="flex-1 gap-2"
            >
              <CreditCard className="h-4 w-4" />진위확인 시작
            </Button>
            <Button
              variant="outline"
              size="icon"
              title="VNC 실시간 뷰어 열기 (자동화 브라우저 화면)"
              onClick={() => window.open(`${getBaseUrl()}/vnc`, "_blank")}
              className="shrink-0"
            >
              <Monitor className="h-4 w-4" />
            </Button>
          </div>
        </div>
      )}

      {phase.kind === "requesting" && (
        <div className="flex items-center gap-2 text-sm text-muted-foreground">
          <Loader2 className="h-4 w-4 animate-spin" />요청 중...
        </div>
      )}

      {phase.kind === "polling" && (
        <div className="space-y-3">
          <LiveShot step={shot.step ?? phase.step} image={shot.image} />
          {shot.image && (
            <div className="rounded-lg overflow-hidden border border-border shadow-sm">
              <img
                src={shot.image}
                alt="자동화 브라우저 화면"
                className="w-full h-auto block"
                style={{ imageRendering: "auto" }}
              />
            </div>
          )}
          <div className="flex items-center justify-between text-xs text-muted-foreground px-1">
            <span>1.2초 간격 갱신</span>
            <span>{Math.max(0, Math.round((phase.expiresAt.getTime() - Date.now()) / 1000))}초 남음</span>
          </div>
        </div>
      )}

      {phase.kind === "verified" && (
        <div className="rounded-lg border border-green-500/30 bg-green-500/5 p-4 space-y-3">
          <div className="flex items-center gap-2">
            <CheckCircle2 className="h-4 w-4 text-green-500" />
            <span className="text-sm font-medium text-green-700 dark:text-green-400">진위확인 완료</span>
          </div>
          <div className="space-y-1 text-sm">
            <p><span className="text-muted-foreground">성명:</span> <span className="font-medium">{phase.name}</span></p>
            <p><span className="text-muted-foreground">결과:</span> <span className="text-green-600 dark:text-green-400 font-medium">{phase.message}</span></p>
            {phase.verifiedAt && (
              <p><span className="text-muted-foreground">확인 시각:</span>{" "}
                <span className="font-mono">{new Date(phase.verifiedAt).toLocaleTimeString("ko-KR")}</span>
              </p>
            )}
          </div>
          <Button variant="outline" size="sm" onClick={handleReset} className="gap-1.5">
            <RefreshCw className="h-3.5 w-3.5" />다시 테스트
          </Button>
        </div>
      )}

      {phase.kind === "failed" && (
        <div className="rounded-lg border border-destructive/30 bg-destructive/5 p-4 space-y-3">
          <div className="flex items-center gap-2">
            <XCircle className="h-4 w-4 text-destructive" />
            <span className="text-sm font-medium text-destructive">진위확인 실패</span>
          </div>
          <p className="text-sm text-muted-foreground">{phase.error}</p>
          <Button variant="outline" size="sm" onClick={handleReset} className="gap-1.5">
            <RefreshCw className="h-3.5 w-3.5" />다시 시도
          </Button>
        </div>
      )}

      {phase.kind === "expired" && (
        <div className="rounded-lg border border-destructive/30 bg-destructive/5 p-4 space-y-3">
          <div className="flex items-center gap-2">
            <Clock className="h-4 w-4 text-destructive" />
            <span className="text-sm font-medium text-destructive">세션 만료</span>
          </div>
          <p className="text-sm text-muted-foreground">세션이 만료되었습니다. 다시 시도해 주세요.</p>
          <Button variant="outline" size="sm" onClick={handleReset} className="gap-1.5">
            <RefreshCw className="h-3.5 w-3.5" />다시 시도
          </Button>
        </div>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// DriverLicenseTestPanel — 운전면허증 진위확인 (공동인증서 P12)
// ---------------------------------------------------------------------------
type DriverLicensePhase =
  | { kind: "idle" }
  | { kind: "requesting" }
  | { kind: "polling"; sessionId: string; expiresAt: Date; step: string }
  | { kind: "verified"; name: string; licenseNumber: string; message: string; verifiedAt: string | null }
  | { kind: "failed"; error: string }
  | { kind: "expired" }
  | { kind: "error"; message: string };

function DriverLicenseTestPanel({
  getAuthHeaders,
}: {
  getAuthHeaders: () => Record<string, string> | null;
}) {
  const [name, setName]                   = useState("이영희");
  const [rrnFront, setRrnFront]           = useState("920305");
  const [rrnBack, setRrnBack]             = useState("");
  const [licenseNumber, setLicenseNumber] = useState("12-22-02234001-90");
  const [serialNumber, setSerialNumber]   = useState("B7A3C2");
  const [phase, setPhase]                 = useState<DriverLicensePhase>({ kind: "idle" });
  const [shot, setShot]                   = useState<{ image: string | null; step: string | null; done: boolean }>({
    image: null, step: null, done: false,
  });
  const pollRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const shotRef = useRef<ReturnType<typeof setInterval> | null>(null);

  const stopPolling = useCallback(() => {
    if (pollRef.current) { clearInterval(pollRef.current); pollRef.current = null; }
  }, []);

  const stopShotPolling = useCallback(() => {
    if (shotRef.current) { clearInterval(shotRef.current); shotRef.current = null; }
  }, []);

  const startShotPolling = useCallback(
    (sessionId: string, authHeaders: Record<string, string>) => {
      stopShotPolling();
      const poll = async () => {
        try {
          const data = await apiFetch<{ image: string | null; step: string | null; done: boolean }>(
            `/api/v1/verify/driver-license/screenshot/${sessionId}`,
            { headers: authHeaders },
          );
          setShot({ image: data.image, step: data.step, done: data.done });
          if (data.done) stopShotPolling();
        } catch { /* transient */ }
      };
      void poll();
      shotRef.current = setInterval(() => void poll(), 1200);
    },
    [stopShotPolling],
  );

  useEffect(() => () => { stopPolling(); stopShotPolling(); }, [stopPolling, stopShotPolling]);

  const handleReset = useCallback(() => {
    stopPolling();
    stopShotPolling();
    setShot({ image: null, step: null, done: false });
    setPhase({ kind: "idle" });
  }, [stopPolling, stopShotPolling]);

  const startVerify = useCallback(async () => {
    const authHeaders = getAuthHeaders();
    if (!authHeaders) return;
    stopPolling();
    setPhase({ kind: "requesting" });

    try {
      const res = await fetch(`${getBaseUrl()}/v1/verify/driver-license`, {
        method: "POST",
        headers: { ...authHeaders, "Content-Type": "application/json" },
        body: JSON.stringify({ name, rrnFront, rrnBack, licenseNumber, serialNumber }),
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({ error: res.statusText })) as Record<string, string>;
        throw new Error(err.error ?? res.statusText);
      }
      const data = await res.json() as { sessionId: string; expiresAt: string };
      const expiresAt = new Date(data.expiresAt);

      setPhase({ kind: "polling", sessionId: data.sessionId, expiresAt, step: "처리 중..." });
      startShotPolling(data.sessionId, authHeaders);

      pollRef.current = setInterval(async () => {
        try {
          const authH = getAuthHeaders();
          if (!authH) return;
          const statusRes = await fetch(
            `${getBaseUrl()}/v1/verify/driver-license/status/${data.sessionId}`,
            { headers: authH },
          );
          if (!statusRes.ok) return;
          const status = await statusRes.json() as {
            status: string; step?: string; name?: string; licenseNumber?: string;
            message?: string; error?: string; verifiedAt?: string;
          };
          const effectiveStatus =
            status.status === "pending" && new Date() > expiresAt ? "expired" : status.status;

          if (effectiveStatus === "verified") {
            stopPolling();
            setPhase({
              kind: "verified",
              name: status.name ?? name,
              licenseNumber: status.licenseNumber ?? licenseNumber,
              message: status.message ?? "진위확인 완료",
              verifiedAt: status.verifiedAt ?? null,
            });
          } else if (effectiveStatus === "failed") {
            stopPolling();
            setPhase({ kind: "failed", error: status.error ?? status.message ?? "인증 실패" });
          } else if (effectiveStatus === "expired") {
            stopPolling();
            setPhase({ kind: "expired" });
          } else {
            setPhase((prev) =>
              prev.kind === "polling" ? { ...prev, step: status.step ?? "처리 중..." } : prev,
            );
          }
        } catch { /* transient */ }
      }, 3000);
    } catch (err: unknown) {
      setPhase({ kind: "error", message: err instanceof Error ? err.message : "알 수 없는 오류" });
    }
  }, [name, rrnFront, rrnBack, licenseNumber, serialNumber, getAuthHeaders, stopPolling, startShotPolling]);

  const canSubmit =
    name.length >= 2 &&
    rrnFront.length === 6 &&
    rrnBack.length === 7 &&
    licenseNumber.length >= 5 &&
    serialNumber.length >= 2;
  const isBusy = phase.kind === "requesting" || phase.kind === "polling";

  return (
    <div className="space-y-5">
      {(phase.kind === "idle" || phase.kind === "error") && (
        <div className="space-y-3">
          {/* 이름 + 면허번호 */}
          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1.5">
              <p className="text-xs font-medium text-muted-foreground">성명</p>
              <Input
                placeholder="홍길동"
                value={name}
                onChange={(e) => setName(e.target.value)}
                maxLength={20}
                disabled={isBusy}
              />
            </div>
            <div className="space-y-1.5">
              <p className="text-xs font-medium text-muted-foreground">운전면허번호</p>
              <Input
                placeholder="12-22-02234001-90"
                value={licenseNumber}
                onChange={(e) => setLicenseNumber(e.target.value)}
                maxLength={20}
                className="font-mono"
                disabled={isBusy}
              />
            </div>
          </div>

          {/* 주민등록번호 */}
          <div className="space-y-1.5">
            <p className="text-xs font-medium text-muted-foreground">주민등록번호 (생년월일 = 앞 6자리)</p>
            <div className="flex items-center gap-2">
              <Input
                placeholder="920305"
                value={rrnFront}
                onChange={(e) => setRrnFront(e.target.value.replace(/\D/g, "").slice(0, 6))}
                maxLength={6}
                className="font-mono text-center"
                disabled={isBusy}
              />
              <span className="text-muted-foreground font-bold shrink-0">―</span>
              <Input
                placeholder="2●●●●●●"
                value={rrnBack}
                onChange={(e) => setRrnBack(e.target.value.replace(/\D/g, "").slice(0, 7))}
                maxLength={7}
                type="password"
                className="font-mono text-center"
                disabled={isBusy}
              />
            </div>
          </div>

          {/* 암호일련번호 */}
          <div className="space-y-1.5">
            <p className="text-xs font-medium text-muted-foreground">암호일련번호</p>
            <Input
              placeholder="B7A3C2"
              value={serialNumber}
              onChange={(e) => setSerialNumber(e.target.value.toUpperCase().slice(0, 10))}
              maxLength={10}
              className="font-mono w-40"
              disabled={isBusy}
            />
          </div>

          {phase.kind === "error" && (
            <p className="text-sm text-destructive">{phase.message}</p>
          )}

          <div className="flex gap-2">
            <Button
              onClick={() => void startVerify()}
              disabled={!canSubmit || !getAuthHeaders() || isBusy}
              className="flex-1 gap-2"
            >
              <Car className="h-4 w-4" />진위확인 시작
            </Button>
            <Button
              variant="outline"
              size="icon"
              title="VNC 실시간 뷰어 열기"
              onClick={() => window.open(`${getBaseUrl()}/vnc`, "_blank")}
              className="shrink-0"
            >
              <Monitor className="h-4 w-4" />
            </Button>
          </div>
        </div>
      )}

      {phase.kind === "requesting" && (
        <div className="flex items-center gap-2 text-sm text-muted-foreground">
          <Loader2 className="h-4 w-4 animate-spin" />요청 중...
        </div>
      )}

      {phase.kind === "polling" && (
        <div className="space-y-3">
          <LiveShot step={shot.step ?? phase.step} image={shot.image} />
          {shot.image && (
            <div className="rounded-lg overflow-hidden border border-border shadow-sm">
              <img
                src={shot.image}
                alt="자동화 브라우저 화면"
                className="w-full h-auto block"
                style={{ imageRendering: "auto" }}
              />
            </div>
          )}
          <div className="flex items-center justify-between text-xs text-muted-foreground px-1">
            <span>1.2초 간격 갱신</span>
            <span>{Math.max(0, Math.round((phase.expiresAt.getTime() - Date.now()) / 1000))}초 남음</span>
          </div>
        </div>
      )}

      {phase.kind === "verified" && (
        <div className="rounded-lg border border-green-500/30 bg-green-500/5 p-4 space-y-3">
          <div className="flex items-center gap-2">
            <CheckCircle2 className="h-4 w-4 text-green-500" />
            <span className="text-sm font-medium text-green-700 dark:text-green-400">진위확인 완료</span>
          </div>
          <div className="space-y-1 text-sm">
            <p><span className="text-muted-foreground">성명:</span> <span className="font-medium">{phase.name}</span></p>
            <p><span className="text-muted-foreground">면허번호:</span> <span className="font-mono">{phase.licenseNumber}</span></p>
            <p><span className="text-muted-foreground">결과:</span> <span className="text-green-600 dark:text-green-400 font-medium">{phase.message}</span></p>
            {phase.verifiedAt && (
              <p><span className="text-muted-foreground">확인 시각:</span>{" "}
                <span className="font-mono">{new Date(phase.verifiedAt).toLocaleTimeString("ko-KR")}</span>
              </p>
            )}
          </div>
          <Button variant="outline" size="sm" onClick={handleReset} className="gap-1.5">
            <RefreshCw className="h-3.5 w-3.5" />다시 테스트
          </Button>
        </div>
      )}

      {phase.kind === "failed" && (
        <div className="rounded-lg border border-destructive/30 bg-destructive/5 p-4 space-y-3">
          <div className="flex items-center gap-2">
            <XCircle className="h-4 w-4 text-destructive" />
            <span className="text-sm font-medium text-destructive">진위확인 실패</span>
          </div>
          <p className="text-sm text-muted-foreground">{phase.error}</p>
          <Button variant="outline" size="sm" onClick={handleReset} className="gap-1.5">
            <RefreshCw className="h-3.5 w-3.5" />다시 시도
          </Button>
        </div>
      )}

      {phase.kind === "expired" && (
        <div className="rounded-lg border border-destructive/30 bg-destructive/5 p-4 space-y-3">
          <div className="flex items-center gap-2">
            <Clock className="h-4 w-4 text-destructive" />
            <span className="text-sm font-medium text-destructive">세션 만료</span>
          </div>
          <p className="text-sm text-muted-foreground">세션이 만료되었습니다. 다시 시도해 주세요.</p>
          <Button variant="outline" size="sm" onClick={handleReset} className="gap-1.5">
            <RefreshCw className="h-3.5 w-3.5" />다시 시도
          </Button>
        </div>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// VerifyTestSection — 통신사 + SMS + 이메일 탭
// ---------------------------------------------------------------------------
export function VerifyTestSection({ apiKeys }: { apiKeys: ApiKey[] }) {
  const [method, setMethod] = useState<VerifyMethod>("carrier");
  const [selectedKeyId, setSelectedKeyId] = useState<string>(apiKeys[0]?.id ?? "");
  const [manualKey, setManualKey] = useState<string>("");
  const [showKey, setShowKey] = useState(false);

  const { data: user } = useGetMe();
  const isAdmin = user?.isAdmin ?? false;

  const getAuthHeaders = useCallback((): Record<string, string> | null => {
    if (isAdmin) {
      const token = localStorage.getItem("verifyme_token");
      if (!token) return null;
      return { "Authorization": `Bearer ${token}` };
    }
    const key = manualKey.trim();
    if (!key) return null;
    return { "X-API-Key": key };
  }, [isAdmin, manualKey]);

  const TABS: { id: VerifyMethod; label: string; icon: React.ReactNode }[] = [
    { id: "carrier",        label: "통신사 인증",         icon: <Smartphone className="h-4 w-4" /> },
    { id: "sms",            label: "SMS 인증",            icon: <MessageSquare className="h-4 w-4" /> },
    { id: "email",          label: "핸드폰번호인증(메일)", icon: <Mail className="h-4 w-4" /> },
    { id: "id-card",        label: "주민등록증 확인",      icon: <CreditCard className="h-4 w-4" /> },
    { id: "driver-license", label: "운전면허증 확인",      icon: <Car className="h-4 w-4" /> },
  ];

  return (
    <div className="space-y-6">
      {isAdmin ? (
        <div className="rounded-lg border border-blue-500/30 bg-blue-500/5 p-4 flex items-center gap-3">
          <Shield className="h-5 w-5 text-blue-500 shrink-0" />
          <div>
            <p className="text-sm text-blue-800 dark:text-blue-300 font-medium">관리자 테스트 모드</p>
            <p className="text-xs text-blue-700 dark:text-blue-400 mt-0.5">
              로그인된 관리자 계정으로 API 키 없이 바로 테스트할 수 있습니다.
            </p>
          </div>
        </div>
      ) : (
        <>
          <div className="rounded-lg border border-amber-500/30 bg-amber-500/5 p-4">
            <p className="text-sm text-amber-800 dark:text-amber-300 font-medium mb-1">
              ⚠️ API 키 전체 값이 필요합니다
            </p>
            <p className="text-xs text-amber-700 dark:text-amber-400">
              보안상 API 키는 생성 시에만 전체 값이 표시됩니다.{" "}
              <strong>API 키</strong> 탭에서 키를 새로 생성하고 전체 값을 아래에 붙여넣기 하세요.
            </p>
          </div>

          <div className="space-y-2">
            <label className="text-sm font-medium">API 키 입력</label>
            <div className="flex gap-2 items-center">
              <Input
                type={showKey ? "text" : "password"}
                placeholder="vm_live_••••••••••••••••"
                value={manualKey}
                onChange={(e) => setManualKey(e.target.value)}
                className="max-w-sm font-mono text-sm"
              />
              <button
                type="button"
                onClick={() => setShowKey((v) => !v)}
                className="p-2 rounded-md text-muted-foreground hover:text-foreground hover:bg-muted transition-colors"
                title={showKey ? "숨기기" : "보기"}
              >
                {showKey ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
              </button>
            </div>
          </div>
        </>
      )}

      {/* 방식 탭 */}
      <div className="flex gap-1 border-b border-border">
        {TABS.map((t) => (
          <button
            key={t.id}
            onClick={() => setMethod(t.id)}
            className={`flex items-center gap-2 px-4 py-2.5 text-sm font-medium border-b-2 transition-colors -mb-px ${
              method === t.id
                ? "border-primary text-primary"
                : "border-transparent text-muted-foreground hover:text-foreground"
            }`}
          >
            {t.icon}
            {t.label}
          </button>
        ))}
      </div>

      {/* 패널 */}
      <div className="pt-2">
        {method === "carrier" ? (
          <CarrierTestPanel getAuthHeaders={getAuthHeaders} />
        ) : method === "sms" ? (
          <SmsTestPanel
            apiKeys={apiKeys}
            selectedKeyId={selectedKeyId}
            onKeyChange={setSelectedKeyId}
            getAuthHeaders={getAuthHeaders}
          />
        ) : method === "email" ? (
          <EmailTestPanel
            apiKeys={apiKeys}
            selectedKeyId={selectedKeyId}
            onKeyChange={setSelectedKeyId}
            getAuthHeaders={getAuthHeaders}
          />
        ) : method === "driver-license" ? (
          <DriverLicenseTestPanel getAuthHeaders={getAuthHeaders} />
        ) : (
          <IdCardTestPanel getAuthHeaders={getAuthHeaders} isAdmin={isAdmin} />
        )}
      </div>

      <div className="border-t border-border pt-4">
        <p className="text-xs text-muted-foreground">
          통신사 인증은 쿼터에서 차감됩니다. SMS·이메일·주민등록증 인증은 차감되지 않습니다.
        </p>
      </div>
    </div>
  );
}
