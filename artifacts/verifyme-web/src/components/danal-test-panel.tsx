/**
 * PASS인증테스트 — 통신사 PASS 인증 테스트 패널.
 *
 * 흐름:
 *   1. POST /v1/verify/danal/request (API 키 필요) → { sessionId, verificationUrl, expiresAt }
 *   2. verificationUrl을 새 창으로 열어 포트원 SDK 호스티드 페이지(@portone/browser-sdk/v2)에서
 *      이름·생년월일·휴대폰번호·통신사를 입력해 인증을 진행한다.
 *   3. GET /v1/verify/danal/status/:sessionId 를 2초 간격으로 폴링해 결과를 확인한다.
 *      실제 인증 결과는 서버가 sessionId로부터 재계산한 identityVerificationId로 포트원에
 *      재조회해 검증하므로(danal.ts 참고), 이 패널은 폴링/표시만 담당한다.
 *
 * 인증 헤더: requireApiKey("danal") → 관리자는 Bearer(JWT), 그 외에는 입력한 X-API-Key.
 */

import { useState, useEffect, useCallback, useRef } from "react";
import { useGetMe } from "@workspace/api-client-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Loader2, CheckCircle2, XCircle, Clock, RefreshCw, ShieldCheck } from "lucide-react";

function formatGender(gender: string | null): string | null {
  if (gender === "M" || gender === "male") return "남성";
  if (gender === "F" || gender === "female") return "여성";
  return null;
}

type DanalPhase =
  | { kind: "idle" }
  | { kind: "requesting" }
  | { kind: "waiting"; sessionId: string; verificationUrl: string; expiresAt: Date }
  | {
      kind: "verified";
      name: string;
      phone: string;
      carrier: string | null;
      birthdate: string | null;
      gender: string | null;
      verifiedAt: string;
    }
  | { kind: "expired" }
  | { kind: "failed"; message: string }
  | { kind: "error"; message: string };

async function apiFetch<T>(path: string, options?: RequestInit): Promise<T> {
  const res = await fetch(path, options);
  const data = (await res.json()) as T & { error?: string };
  if (!res.ok) throw new Error((data as { error?: string }).error ?? `HTTP ${res.status}`);
  return data;
}

function Countdown({ expiresAt }: { expiresAt: Date }) {
  const [, force] = useState(0);
  useEffect(() => {
    const t = setInterval(() => force((n) => n + 1), 1000);
    return () => clearInterval(t);
  }, []);
  const ms = expiresAt.getTime() - Date.now();
  const totalSec = Math.max(0, Math.ceil(ms / 1000));
  const m = Math.floor(totalSec / 60);
  const s = totalSec % 60;
  return (
    <span className="inline-flex items-center gap-1 text-xs text-muted-foreground">
      <Clock className="h-3 w-3" /> {m}:{String(s).padStart(2, "0")}
    </span>
  );
}

export function DanalTestPanel() {
  const { data: user } = useGetMe();
  const isAdmin = user?.isAdmin ?? false;
  const [manualKey, setManualKey] = useState("");
  const [phase, setPhase] = useState<DanalPhase>({ kind: "idle" });
  const pollRef = useRef<ReturnType<typeof setInterval> | null>(null);

  const stopPoll = useCallback(() => {
    if (pollRef.current) {
      clearInterval(pollRef.current);
      pollRef.current = null;
    }
  }, []);
  useEffect(() => () => stopPoll(), [stopPoll]);

  const getAuthHeaders = useCallback((): Record<string, string> | null => {
    if (isAdmin) {
      const token = localStorage.getItem("verifyme_token");
      return token ? { Authorization: `Bearer ${token}` } : null;
    }
    const key = manualKey.trim();
    return key ? { "X-API-Key": key } : null;
  }, [isAdmin, manualKey]);

  const reset = () => {
    stopPoll();
    setPhase({ kind: "idle" });
  };

  const startVerify = useCallback(async () => {
    const headers = getAuthHeaders();
    if (!headers) return;

    // 팝업 차단 우회: window.open()은 사용자 제스처 컨텍스트 안에서 동기적으로 호출해야 한다.
    // await 이후에 호출하면 브라우저가 팝업을 차단하므로, 먼저 빈 창을 열고
    // API 응답 후 URL을 설정한다. noopener를 쓰면 참조가 끊겨 location.href를 설정할 수
    // 없으므로 여기서는 제거한다(verificationUrl은 우리 도메인이므로 보안상 안전).
    const newWin = window.open("", "_blank", "width=480,height=760");

    stopPoll();
    setPhase({ kind: "requesting" });
    try {
      const res = await apiFetch<{ sessionId: string; verificationUrl: string; expiresAt: string }>(
        "/api/v1/verify/danal/request",
        {
          method: "POST",
          headers: { ...headers, "Content-Type": "application/json" },
          body: JSON.stringify({}),
        },
      );
      const expiresAt = new Date(res.expiresAt);
      if (newWin) {
        newWin.location.href = res.verificationUrl;
      } else {
        // 브라우저 설정으로 인해 창이 차단된 경우 — 아래 링크 안내로 대체
      }
      setPhase({ kind: "waiting", sessionId: res.sessionId, verificationUrl: res.verificationUrl, expiresAt });

      pollRef.current = setInterval(async () => {
        try {
          const s = await apiFetch<{
            status: string;
            name?: string | null;
            phone?: string | null;
            carrier?: string | null;
            birthdate?: string | null;
            gender?: string | null;
            verifiedAt?: string | null;
          }>(`/api/v1/verify/danal/status/${res.sessionId}`, { headers });
          const eff = s.status === "pending" && new Date() > expiresAt ? "expired" : s.status;
          if (eff === "verified") {
            stopPoll();
            setPhase({
              kind: "verified",
              name: s.name ?? "",
              phone: s.phone ?? "",
              carrier: s.carrier ?? null,
              birthdate: s.birthdate ?? null,
              gender: s.gender ?? null,
              verifiedAt: s.verifiedAt ?? new Date().toISOString(),
            });
          } else if (eff === "expired") {
            stopPoll();
            setPhase({ kind: "expired" });
          } else if (eff === "failed") {
            stopPoll();
            setPhase({ kind: "failed", message: "본인인증에 실패했습니다." });
          }
        } catch {
          /* transient */
        }
      }, 2000);
    } catch (err: unknown) {
      if (newWin) newWin.close();
      setPhase({ kind: "error", message: err instanceof Error ? err.message : "알 수 없는 오류" });
    }
  }, [getAuthHeaders, stopPoll]);

  const busy = phase.kind === "requesting" || phase.kind === "waiting";

  return (
    <div className="space-y-4 max-w-md">
      <p className="text-sm text-muted-foreground">
        통신사 PASS 인증으로 본인인증을 테스트 합니다. "인증 요청"을 누르면
        새 창으로 인증 페이지가 열리고, 이름·생년월일·휴대폰번호·통신사는 그 창에서 직접 입력합니다.
      </p>

      {!isAdmin && (
        <div className="space-y-1">
          <label className="text-xs font-medium text-muted-foreground">API 키</label>
          <Input
            type="password"
            placeholder="vm_live_••••••••"
            value={manualKey}
            onChange={(e) => setManualKey(e.target.value)}
            className="h-9 font-mono text-sm"
            disabled={busy}
          />
        </div>
      )}

      {(phase.kind === "idle" || phase.kind === "requesting") && (
        <Button onClick={() => void startVerify()} disabled={busy || !getAuthHeaders()} className="gap-2">
          {phase.kind === "requesting" && <Loader2 className="h-4 w-4 animate-spin" />}
          <ShieldCheck className="h-4 w-4" /> 인증 요청
        </Button>
      )}

      {phase.kind === "waiting" && (
        <div className="space-y-3 rounded-lg border border-primary/30 bg-primary/5 p-4">
          <div className="flex items-center gap-2 text-sm font-medium text-primary">
            <Loader2 className="h-4 w-4 animate-spin" /> 새 창에서 다날 본인인증을 완료해주세요
            <Countdown expiresAt={phase.expiresAt} />
          </div>
          <p className="text-xs text-muted-foreground">
            팝업이 차단된 경우{" "}
            <a
              href={phase.verificationUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="font-medium text-primary underline"
            >
              여기를 눌러 인증 페이지를 여세요
            </a>
            . 인증을 완료하면 자동으로 결과가 표시됩니다.
          </p>
          <Button variant="outline" size="sm" onClick={reset} className="gap-1.5">
            <XCircle className="h-3.5 w-3.5" />
            취소
          </Button>
        </div>
      )}

      {phase.kind === "verified" && (
        <div className="space-y-3 rounded-lg border border-emerald-500/30 bg-emerald-500/5 p-4">
          <div className="flex items-center gap-2 text-sm font-semibold text-emerald-600">
            <CheckCircle2 className="h-5 w-5" /> 본인인증 완료
          </div>
          <dl className="space-y-1 text-sm">
            <div className="flex gap-2">
              <dt className="w-20 text-muted-foreground">이름</dt>
              <dd className="font-medium">{phase.name || "-"}</dd>
            </div>
            <div className="flex gap-2">
              <dt className="w-20 text-muted-foreground">휴대폰번호</dt>
              <dd className="font-medium">{phase.phone || "-"}</dd>
            </div>
            <div className="flex gap-2">
              <dt className="w-20 text-muted-foreground">통신사</dt>
              <dd className="font-medium">{phase.carrier?.toUpperCase() ?? "-"}</dd>
            </div>
            <div className="flex gap-2">
              <dt className="w-20 text-muted-foreground">생년월일</dt>
              <dd className="font-medium">{phase.birthdate || "-"}</dd>
            </div>
            <div className="flex gap-2">
              <dt className="w-20 text-muted-foreground">성별</dt>
              <dd className="font-medium">{formatGender(phase.gender) ?? "-"}</dd>
            </div>
            <div className="flex gap-2">
              <dt className="w-20 text-muted-foreground">인증 시각</dt>
              <dd className="font-mono">{new Date(phase.verifiedAt).toLocaleTimeString("ko-KR")}</dd>
            </div>
          </dl>
          <Button variant="outline" size="sm" onClick={reset} className="gap-1.5">
            <RefreshCw className="h-3.5 w-3.5" />
            다시 테스트
          </Button>
        </div>
      )}

      {phase.kind === "expired" && (
        <div className="space-y-3 rounded-lg border border-destructive/30 bg-destructive/5 p-4">
          <div className="flex items-center gap-2 text-sm font-semibold text-destructive">
            <Clock className="h-4 w-4" /> 세션 만료
          </div>
          <p className="text-sm text-muted-foreground">10분이 경과하여 세션이 만료되었습니다.</p>
          <Button variant="outline" size="sm" onClick={reset} className="gap-1.5">
            <RefreshCw className="h-3.5 w-3.5" />
            다시 시도
          </Button>
        </div>
      )}

      {phase.kind === "failed" && (
        <div className="space-y-3 rounded-lg border border-destructive/30 bg-destructive/5 p-4">
          <div className="flex items-center gap-2 text-sm font-semibold text-destructive">
            <XCircle className="h-4 w-4" /> 인증 실패
          </div>
          <p className="text-sm text-muted-foreground">{phase.message}</p>
          <Button variant="outline" size="sm" onClick={reset} className="gap-1.5">
            <RefreshCw className="h-3.5 w-3.5" />
            다시 시도
          </Button>
        </div>
      )}

      {phase.kind === "error" && (
        <div className="space-y-3 rounded-lg border border-destructive/30 bg-destructive/5 p-4">
          <div className="flex items-center gap-2 text-sm font-semibold text-destructive">
            <XCircle className="h-4 w-4" /> 오류
          </div>
          <p className="text-sm text-muted-foreground">{phase.message}</p>
          <Button variant="outline" size="sm" onClick={reset} className="gap-1.5">
            <RefreshCw className="h-3.5 w-3.5" />
            다시 시도
          </Button>
        </div>
      )}
    </div>
  );
}

export function DanalTestSection() {
  return <DanalTestPanel />;
}
