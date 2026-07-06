/**
 * 간편인증테스트 — 네이버 계정으로 이름·휴대폰번호·생년월일·성별을 검증하는 테스트 패널.
 *
 * 네이버 로그인 패널 (탭: "네이버 로그인"):
 *   - 이름/휴대폰번호/생년월일(YYYYMMDD)/성별 입력 → /v1/verify/naver/start 호출 → 네이버 로그인으로 리디렉션
 *   - 네이버가 /v1/verify/naver/callback으로 리디렉션 후 대시보드(?tab=easy-auth&naver_result=...)로 복귀
 *   - 복귀 시 /v1/verify/naver/status/:sessionId 로 최종 결과 확인
 *   - 서비스 로그인/가입에도 쓰이는 앱(NAVER_CLIENT_ID/SECRET)의 자격증명을 재사용한다.
 *
 * 네이버 본인인증 패널 (탭: "네이버 본인인증"):
 *   - /v1/verify/naver-idverify/* 엔드포인트를 사용하는 "네이버 인증서" Profile 방식 서버-서버 API.
 *   - 이름/휴대폰번호/생년월일/성별 입력 → /v1/verify/naver-idverify/start 호출 시 서버가
 *     이 정보를 암호화해 네이버 인증서 인증 요청 API로 직접 전송한다 (리디렉션 없음).
 *   - 사용자의 네이버 앱에 인증 요청 푸시 알림이 전송되면, 화면은 "네이버앱에서 인증을 완료해주세요"
 *     대기 상태로 전환되어 /v1/verify/naver-idverify/status/:sessionId 를 주기적으로 폴링한다.
 *   - 사용자가 네이버앱에서 인증서로 인증을 완료하면 서버가 결과 조회 API로 프로필(이름/휴대폰/
 *     생년월일/성별/CI)을 받아와 입력값과 대조하고, 폴링 응답에 최종 결과가 반영된다.
 *   - 로그인용 앱(NAVER_CLIENT_ID)은 이 플로우에서 전혀 쓰이지 않는다.
 *
 * 카카오 로그인 패널 (탭: "카카오 로그인"):
 *   - 이름/휴대폰번호/생년월일(YYYYMMDD)/성별 입력 → /v1/verify/kakao/start 호출 → 카카오 로그인으로 리디렉션
 *   - 카카오가 /v1/verify/kakao/callback으로 리디렉션 후 대시보드(?tab=easy-auth&kakao_result=...)로 복귀
 *   - 복귀 시 /v1/verify/kakao/status/:sessionId 로 최종 결과 확인
 *   - 서비스 로그인/가입에도 쓰이는 앱(KAKAO_CLIENT_ID/SECRET)의 자격증명을 재사용한다.
 *   - 이름/휴대폰번호/생일/출생연도/성별은 카카오 "선택 동의" 항목이라 콘솔에서 활성화되어 있어야 한다.
 */

import { useState, useEffect, useCallback } from "react";
import { useSearch, useLocation } from "wouter";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Loader2,
  CheckCircle2,
  XCircle,
  Clock,
  RefreshCw,
} from "lucide-react";

type EasyAuthMethod = "naver" | "naver_idverify" | "kakao";

interface NaverProfileExtra {
  nickname: string | null;
  email: string | null;
  profileImage: string | null;
  gender: string | null;
  age: string | null;
}

function formatGender(gender: string | null): string | null {
  if (gender === "M") return "남성";
  if (gender === "F") return "여성";
  return null;
}

/** verification_sessions.verified_gender 컬럼 값("male"/"female"/"unknown")을 화면 표기로 변환 */
function formatVerifiedGender(gender: string | null): string | null {
  if (gender === "male") return "남성";
  if (gender === "female") return "여성";
  return null;
}

type NaverPhase =
  | { kind: "idle" }
  | { kind: "requesting" }
  | { kind: "redirecting" }
  | { kind: "checking" }
  | { kind: "waiting_push"; sessionId: string; expiresAt: string }
  | {
      kind: "verified";
      name: string;
      birthdate: string;
      gender: string | null;
      verifiedAt: string;
      profile: NaverProfileExtra | null;
      nameSkipped?: boolean;
    }
  | { kind: "mismatch" }
  | { kind: "cancelled" }
  | { kind: "expired" }
  | { kind: "error"; message: string };

async function apiFetch<T>(path: string, options: RequestInit): Promise<T> {
  const res = await fetch(path, options);
  const data = (await res.json()) as T & { error?: string };
  if (!res.ok) {
    throw new Error((data as { error?: string }).error ?? `HTTP ${res.status}`);
  }
  return data;
}

function getAuthHeaders(): Record<string, string> | null {
  const token = localStorage.getItem("verifyme_token");
  if (!token) return null;
  return { Authorization: `Bearer ${token}` };
}

// ---------------------------------------------------------------------------
// NaverStylePanel — "네이버 로그인" / "네이버 본인인증" 공통 UI
// (엔드포인트 경로와 리디렉션 method 파라미터만 다르고 흐름은 동일하다)
// ---------------------------------------------------------------------------
interface NaverStylePanelProps {
  /** 백엔드 라우트 경로 세그먼트: "naver", "naver-idverify" 또는 "kakao" */
  apiSlug: "naver" | "naver-idverify" | "kakao";
  /** 콜백이 대시보드로 돌아올 때 실어 보내는 ?method= 값 */
  methodParam: "naver" | "naver_idverify" | "kakao";
  /** 화면 문구에 쓰이는 서비스명: "네이버" 또는 "카카오" */
  providerLabel: string;
  description: string;
  actionLabel: string;
  /**
   * "redirect"(기본값): /start 응답의 authUrl로 리디렉션 후 콜백으로 복귀하는 방식 (네이버/카카오 로그인).
   * "poll": 리디렉션 없이 /start 후 네이버앱 푸시 인증을 기다리며 /status를 폴링하는 방식 (네이버 본인인증).
   */
  mode?: "redirect" | "poll";
}

const POLL_INTERVAL_MS = 3000;

function NaverStylePanel({
  apiSlug,
  methodParam,
  providerLabel,
  description,
  actionLabel,
  mode = "redirect",
}: NaverStylePanelProps) {
  const search = useSearch();
  const [, setLocation] = useLocation();
  const [name, setName] = useState("");
  const [phone, setPhone] = useState("");
  const [birthdate, setBirthdate] = useState("");
  const [gender, setGender] = useState<"M" | "F" | "">("");
  const [phase, setPhase] = useState<NaverPhase>({ kind: "idle" });

  // 네이버 로그인에서 복귀했을 때 결과를 확인한다.
  useEffect(() => {
    const params = new URLSearchParams(search);
    const method = params.get("method");
    const result = params.get("naver_result");
    if (method !== methodParam || !result) return;

    const sessionId = params.get("sessionId");
    setLocation("/dashboard?tab=easy-auth", { replace: true });

    if (result === "expired") {
      setPhase({ kind: "expired" });
      return;
    }
    if (result === "mismatch") {
      setPhase({ kind: "mismatch" });
      return;
    }
    if (result === "error" || !sessionId) {
      setPhase({ kind: "error", message: `${providerLabel} 인증 중 오류가 발생했습니다.` });
      return;
    }

    setPhase({ kind: "checking" });
    const headers = getAuthHeaders();
    if (!headers) {
      setPhase({ kind: "error", message: "로그인이 필요합니다." });
      return;
    }
    apiFetch<{
      status: string;
      name: string | null;
      birthdate: string | null;
      gender: string | null;
      verifiedAt: string | null;
      profile: NaverProfileExtra | null;
      nameSkipped?: boolean | null;
    }>(`/api/v1/verify/${apiSlug}/status/${sessionId}`, { headers })
      .then((data) => {
        if (data.status === "verified") {
          setPhase({
            kind: "verified",
            name: data.name ?? "",
            birthdate: data.birthdate ?? "",
            gender: data.gender ?? null,
            verifiedAt: data.verifiedAt ?? new Date().toISOString(),
            profile: data.profile ?? null,
            nameSkipped: !!data.nameSkipped,
          });
        } else if (data.status === "expired") {
          setPhase({ kind: "expired" });
        } else {
          setPhase({ kind: "mismatch" });
        }
      })
      .catch((err: unknown) => {
        setPhase({ kind: "error", message: err instanceof Error ? err.message : "확인 중 오류" });
      });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const startVerify = useCallback(async () => {
    const headers = getAuthHeaders();
    if (!headers) {
      setPhase({ kind: "error", message: "로그인이 필요합니다." });
      return;
    }
    setPhase({ kind: "requesting" });
    try {
      if (mode === "poll") {
        const res = await apiFetch<{ sessionId: string; status: string; expiresAt: string }>(
          `/api/v1/verify/${apiSlug}/start`,
          {
            method: "POST",
            headers: { ...headers, "Content-Type": "application/json" },
            body: JSON.stringify({ name, phone, birthdate, gender }),
          },
        );
        setPhase({ kind: "waiting_push", sessionId: res.sessionId, expiresAt: res.expiresAt });
        return;
      }
      const res = await apiFetch<{ authUrl: string; sessionId: string }>(
        `/api/v1/verify/${apiSlug}/start`,
        {
          method: "POST",
          headers: { ...headers, "Content-Type": "application/json" },
          body: JSON.stringify({ name, phone, birthdate, gender }),
        },
      );
      setPhase({ kind: "redirecting" });
      window.location.href = res.authUrl;
    } catch (err: unknown) {
      setPhase({ kind: "error", message: err instanceof Error ? err.message : "알 수 없는 오류" });
    }
  }, [apiSlug, mode, name, phone, birthdate, gender]);

  // "poll" 모드(네이버 본인인증): 리디렉션 없이 네이버앱 푸시 인증 완료를 기다리며 상태를 폴링한다.
  useEffect(() => {
    if (mode !== "poll" || phase.kind !== "waiting_push") return;
    const { sessionId, expiresAt } = phase;
    const headers = getAuthHeaders();
    if (!headers) {
      setPhase({ kind: "error", message: "로그인이 필요합니다." });
      return;
    }

    let cancelled = false;

    const tick = async () => {
      if (cancelled) return;
      if (new Date() > new Date(expiresAt)) {
        setPhase({ kind: "expired" });
        return;
      }
      try {
        const data = await apiFetch<{
          status: string;
          name: string | null;
          birthdate: string | null;
          gender: string | null;
          verifiedAt: string | null;
          error: string | null;
        }>(`/api/v1/verify/${apiSlug}/status/${sessionId}`, { headers });
        if (cancelled) return;

        if (data.status === "verified") {
          setPhase({
            kind: "verified",
            name: data.name ?? "",
            birthdate: data.birthdate ?? "",
            gender: data.gender ?? null,
            verifiedAt: data.verifiedAt ?? new Date().toISOString(),
            profile: null,
          });
        } else if (data.status === "expired") {
          setPhase({ kind: "expired" });
        } else if (data.status === "failed") {
          setPhase(data.error === "USER_CANCELLED" ? { kind: "cancelled" } : { kind: "mismatch" });
        }
        // status === "pending" → 다음 tick에서 계속 폴링
      } catch (err: unknown) {
        if (!cancelled) {
          setPhase({ kind: "error", message: err instanceof Error ? err.message : "확인 중 오류" });
        }
      }
    };

    void tick();
    const interval = setInterval(() => void tick(), POLL_INTERVAL_MS);
    return () => {
      cancelled = true;
      clearInterval(interval);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mode, phase.kind === "waiting_push" ? phase.sessionId : null]);

  const reset = () => {
    setName("");
    setPhone("");
    setBirthdate("");
    setGender("");
    setPhase({ kind: "idle" });
  };

  const canSubmit =
    name.trim().length > 0 &&
    phone.replace(/\D/g, "").length >= 10 &&
    /^\d{8}$/.test(birthdate) &&
    (gender === "M" || gender === "F");

  const formBusy = phase.kind === "requesting" || phase.kind === "redirecting";

  return (
    <div className="space-y-4">
      <p className="text-sm text-muted-foreground">{description}</p>

      {(phase.kind === "idle" || formBusy) && (
        <div className="space-y-3 max-w-sm">
          <div className="space-y-1.5">
            <label className="text-sm font-medium">이름</label>
            <Input
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="홍길동"
              disabled={formBusy}
            />
          </div>
          <div className="space-y-1.5">
            <label className="text-sm font-medium">휴대폰번호</label>
            <Input
              value={phone}
              onChange={(e) => setPhone(e.target.value.replace(/[^0-9]/g, ""))}
              placeholder="01012345678"
              maxLength={11}
              disabled={formBusy}
              className="font-mono"
            />
          </div>
          <div className="space-y-1.5">
            <label className="text-sm font-medium">생년월일 (YYYYMMDD)</label>
            <Input
              value={birthdate}
              onChange={(e) => setBirthdate(e.target.value.replace(/[^0-9]/g, ""))}
              placeholder="19900101"
              maxLength={8}
              disabled={formBusy}
              className="font-mono"
            />
          </div>
          <div className="space-y-1.5">
            <label className="text-sm font-medium">성별</label>
            <div className="flex gap-2">
              <button
                type="button"
                onClick={() => setGender("M")}
                disabled={formBusy}
                className={`flex-1 rounded-md border px-3 py-2 text-sm font-medium transition-colors ${
                  gender === "M"
                    ? "border-primary bg-primary/10 text-primary"
                    : "border-border text-muted-foreground hover:text-foreground"
                }`}
              >
                남성
              </button>
              <button
                type="button"
                onClick={() => setGender("F")}
                disabled={formBusy}
                className={`flex-1 rounded-md border px-3 py-2 text-sm font-medium transition-colors ${
                  gender === "F"
                    ? "border-primary bg-primary/10 text-primary"
                    : "border-border text-muted-foreground hover:text-foreground"
                }`}
              >
                여성
              </button>
            </div>
          </div>
          <Button onClick={() => void startVerify()} disabled={!canSubmit || formBusy} className="gap-2">
            {formBusy && <Loader2 className="h-4 w-4 animate-spin" />}
            {actionLabel}
          </Button>
        </div>
      )}

      {phase.kind === "checking" && (
        <div className="rounded-lg border border-border bg-muted/30 p-4 flex items-center gap-2">
          <Loader2 className="h-4 w-4 animate-spin text-primary" />
          <span className="text-sm">{providerLabel} 인증 결과 확인 중…</span>
        </div>
      )}

      {phase.kind === "waiting_push" && (
        <div className="rounded-lg border border-border bg-muted/30 p-4 space-y-2 max-w-sm">
          <div className="flex items-center gap-2">
            <Loader2 className="h-4 w-4 animate-spin text-primary" />
            <span className="text-sm font-medium">{providerLabel}앱에서 인증을 완료해주세요</span>
          </div>
          <p className="text-sm text-muted-foreground">
            {providerLabel}앱으로 인증 요청 알림을 보냈습니다. 알림을 눌러 인증서로 인증을 완료하면
            자동으로 결과가 반영됩니다.
          </p>
          <Button variant="outline" size="sm" onClick={reset} className="gap-1.5">
            <XCircle className="h-3.5 w-3.5" />취소
          </Button>
        </div>
      )}

      {phase.kind === "verified" && (
        <div className="rounded-lg border border-green-500/30 bg-green-500/5 p-4 space-y-3">
          <div className="flex items-center gap-2">
            <CheckCircle2 className="h-5 w-5 text-green-500" />
            <span className="font-medium text-green-700 dark:text-green-400">본인인증 완료</span>
          </div>
          <div className="space-y-1 text-sm">
            <p>
              <span className="text-muted-foreground">이름:</span>{" "}
              {phase.nameSkipped ? (
                <span className="font-medium text-amber-600 dark:text-amber-500">
                  확인 안 됨 ({providerLabel} 계정에 실명인증 정보 없음)
                </span>
              ) : (
                <span className="font-medium">{phase.name}</span>
              )}
            </p>
            <p>
              <span className="text-muted-foreground">생년월일:</span>{" "}
              <span className="font-mono font-medium">{phase.birthdate}</span>
            </p>
            {formatVerifiedGender(phase.gender) && (
              <p>
                <span className="text-muted-foreground">성별:</span>{" "}
                <span className="font-medium">{formatVerifiedGender(phase.gender)}</span>
              </p>
            )}
            <p>
              <span className="text-muted-foreground">인증 시각:</span>{" "}
              <span className="font-mono">{new Date(phase.verifiedAt).toLocaleTimeString("ko-KR")}</span>
            </p>
          </div>

          {phase.profile && (
            <div className="rounded-md border border-border bg-background/60 p-3 flex items-start gap-3">
              {phase.profile.profileImage ? (
                <img
                  src={phase.profile.profileImage}
                  alt={`${providerLabel} 프로필 이미지`}
                  className="h-12 w-12 rounded-full object-cover flex-shrink-0"
                />
              ) : (
                <div className="h-12 w-12 rounded-full bg-muted flex-shrink-0" />
              )}
              <div className="space-y-1 text-sm">
                <p className="font-medium">
                  {phase.profile.nickname ?? `${providerLabel} 프로필 정보`}
                </p>
                <div className="flex flex-wrap gap-x-4 gap-y-1 text-muted-foreground">
                  {phase.profile.email && <span>이메일: {phase.profile.email}</span>}
                  {formatGender(phase.profile.gender) && (
                    <span>성별: {formatGender(phase.profile.gender)}</span>
                  )}
                  {phase.profile.age && <span>연령대: {phase.profile.age}</span>}
                </div>
              </div>
            </div>
          )}

          <Button variant="outline" size="sm" onClick={reset} className="gap-1.5">
            <RefreshCw className="h-3.5 w-3.5" />다시 테스트
          </Button>
        </div>
      )}

      {phase.kind === "mismatch" && (
        <div className="rounded-lg border border-destructive/30 bg-destructive/5 p-4 space-y-3">
          <div className="flex items-center gap-2">
            <XCircle className="h-4 w-4 text-destructive" />
            <span className="font-medium text-destructive">인증 실패</span>
          </div>
          <p className="text-sm text-muted-foreground">
            {providerLabel} 프로필의 이름·휴대폰번호·생년월일·성별 중 일부가 입력한 정보와 일치하지 않습니다.
          </p>
          <Button variant="outline" size="sm" onClick={reset} className="gap-1.5">
            <RefreshCw className="h-3.5 w-3.5" />다시 시도
          </Button>
        </div>
      )}

      {phase.kind === "cancelled" && (
        <div className="rounded-lg border border-destructive/30 bg-destructive/5 p-4 space-y-3">
          <div className="flex items-center gap-2">
            <XCircle className="h-4 w-4 text-destructive" />
            <span className="font-medium text-destructive">인증 취소됨</span>
          </div>
          <p className="text-sm text-muted-foreground">{providerLabel}앱에서 인증을 취소했습니다.</p>
          <Button variant="outline" size="sm" onClick={reset} className="gap-1.5">
            <RefreshCw className="h-3.5 w-3.5" />다시 시도
          </Button>
        </div>
      )}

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

      {phase.kind === "error" && (
        <div className="rounded-lg border border-destructive/30 bg-destructive/5 p-4 space-y-3">
          <div className="flex items-center gap-2">
            <XCircle className="h-4 w-4 text-destructive" />
            <span className="font-medium text-destructive">오류</span>
          </div>
          <p className="text-sm text-muted-foreground">{phase.message}</p>
          <Button variant="outline" size="sm" onClick={reset} className="gap-1.5">
            <RefreshCw className="h-3.5 w-3.5" />다시 시도
          </Button>
        </div>
      )}
    </div>
  );
}

function NaverPanel() {
  return (
    <NaverStylePanel
      apiSlug="naver"
      methodParam="naver"
      providerLabel="네이버"
      description="네이버 로그인으로 이름·휴대폰번호·생년월일·성별을 검증합니다. 검증할 정보를 입력하고 네이버 로그인을 진행하면,
        네이버 프로필과 대조하여 일치 여부를 확인합니다."
      actionLabel="네이버로 인증하기"
    />
  );
}

function NaverIdverifyPanel() {
  return (
    <NaverStylePanel
      apiSlug="naver-idverify"
      methodParam="naver_idverify"
      providerLabel="네이버"
      description="네이버 인증서로 본인확인을 진행합니다. 입력한 이름·휴대폰번호·생년월일·성별을 네이버로
        전송하면 네이버앱에 인증 요청 알림이 전송되고, 인증서로 인증을 완료하면 자동으로 결과가
        반영됩니다 (별도 화면 이동 없음)."
      actionLabel="네이버 본인인증 요청 보내기"
      mode="poll"
    />
  );
}

// ---------------------------------------------------------------------------
// KakaoPanel — "카카오 로그인" 간편인증 (NaverStylePanel과 동일한 흐름을 재사용)
// ---------------------------------------------------------------------------
function KakaoPanel() {
  return (
    <NaverStylePanel
      apiSlug="kakao"
      methodParam="kakao"
      providerLabel="카카오"
      description="카카오 로그인으로 이름·휴대폰번호·생년월일·성별을 검증합니다. 검증할 정보를 입력하고 카카오 로그인을 진행하면,
        카카오 프로필과 대조하여 일치 여부를 확인합니다."
      actionLabel="카카오로 인증하기"
    />
  );
}

// ---------------------------------------------------------------------------
// EasyAuthTestSection
// ---------------------------------------------------------------------------
export function EasyAuthTestSection() {
  const [method, setMethod] = useState<EasyAuthMethod>("naver");

  const TABS: { id: EasyAuthMethod; label: string }[] = [
    { id: "naver", label: "네이버 로그인" },
    { id: "naver_idverify", label: "네이버 본인인증" },
    { id: "kakao", label: "카카오 로그인" },
  ];

  return (
    <div className="space-y-6">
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
            {t.label}
          </button>
        ))}
      </div>

      <div className="pt-2">
        {method === "naver" && <NaverPanel />}
        {method === "naver_idverify" && <NaverIdverifyPanel />}
        {method === "kakao" && <KakaoPanel />}
      </div>
    </div>
  );
}
