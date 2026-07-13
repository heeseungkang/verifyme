/**
 * 통합 인증 테스트 — 정부24 "간편인증" 팝업 스타일의 단일 모달.
 *
 * 9가지 인증 방식을 좌측 아이콘 그리드에서 선택하고, 우측 공통 폼(이름/생년월일/휴대폰번호)과
 * 방식별 추가 필드(성별·통신사)를 입력한 뒤, 3가지 동의(+전체동의)를 체크하면 "인증 요청"이 활성화된다.
 *
 * 재사용:
 *   - 통신사(KT/LG/SK): verify-test-panel의 useCarrierFlow + CarrierResultViews를 그대로 사용.
 *   - SMS/이메일:       smsVerify / emailVerify (요청 + 2초 폴링)를 이 파일에서 소규모로 재구현.
 *   - 네이버/카카오 로그인: /start로 리디렉션(returnTab:"unified") 후 콜백이 ?tab=unified로 복귀.
 *   - 네이버 본인인증:   /start 후 3초 폴링(리디렉션 없음).
 *   - 다날 본인인증(PortOne V2): /request로 세션 생성 → 호스티드 페이지를 새 창으로 열고 2초 폴링.
 *     실제 인증 결과는 서버가 sessionId로부터 다시 계산한 identityVerificationId로 포트원에
 *     재조회해 검증하므로(portone.ts 참고), 이 패널은 폴링/표시만 담당한다.
 *
 * 인증 헤더:
 *   - 네이버/카카오/네이버본인인증: requireJwt → 항상 Bearer(localStorage.verifyme_token).
 *   - 통신사/SMS/이메일/다날:       requireApiKey → 관리자는 Bearer, 그 외에는 입력한 X-API-Key.
 */

import { useState, useEffect, useRef, useCallback, type ReactNode } from "react";
import { useSearch, useLocation } from "wouter";
import {
  useCarrierFlow,
  CarrierResultViews,
  KT_CARRIER_OPTIONS,
  LGU_CARRIER_OPTIONS,
  SKT_CARRIER_OPTIONS,
  toYYMMDD,
} from "@/components/verify-test-panel";
import {
  smsVerifyRequest,
  smsVerifyStatus,
  emailVerifyRequest,
  emailVerifyStatus,
  useGetMe,
} from "@workspace/api-client-react";
import type { CarrierCode } from "@/lib/carrier-failure";
import { formatPhoneDisplay } from "@/lib/utils";
import passLogo from "@assets/image_1783405321829.png";
import naverLogo from "@assets/image_1783347389053.png";
import kakaoLogo from "@assets/image_1783347398943.png";
import kakaoPayLogo from "@assets/image_1783859401230.png";
import sktLogo from "@assets/image_1783348958900.png";
import ktLogo from "@assets/image_1783348987366.png";
import lguLogo from "@assets/image_1783350290929.png";
import smsLogo from "@assets/image_1783347526096.png";
import mailIcon from "@assets/image_1783348866620.png";
import {
  Dialog,
  DialogContent,
  DialogTitle,
} from "@/components/ui/dialog";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Loader2,
  CheckCircle2,
  XCircle,
  Clock,
  ShieldCheck,
  ChevronDown,
  ExternalLink,
  QrCode,
} from "lucide-react";

// ---------------------------------------------------------------------------
// 방식 정의
// ---------------------------------------------------------------------------
type MethodKind = "redirect" | "poll" | "carrier" | "sms" | "email" | "danal";

interface MethodDef {
  id: string;
  label: string;
  kind: MethodKind;
  apiSlug?: "naver" | "naver-idverify" | "kakao" | "kakaopay";
  portal?: "kt" | "lgu" | "skt";
  tile: ReactNode;
}

function LogoTile({ src, alt, flush = false }: { src: string; alt: string; flush?: boolean }) {
  return (
    <span
      className={`flex h-14 w-14 items-center justify-center overflow-hidden rounded-xl shadow-sm ${
        flush ? "" : "border border-border bg-white p-2"
      }`}
    >
      <img src={src} alt={alt} className={flush ? "h-full w-full object-cover" : "h-full w-full object-contain"} />
    </span>
  );
}

function TextTile({ label, className }: { label: string; className: string }) {
  return (
    <span
      className={`flex h-14 w-14 items-center justify-center rounded-xl text-sm font-bold text-white shadow-sm ${className}`}
    >
      {label}
    </span>
  );
}

const METHODS: MethodDef[] = [
  { id: "naver", label: "네이버 로그인", kind: "redirect", apiSlug: "naver", tile: <LogoTile src={naverLogo} alt="네이버" flush /> },
  { id: "kakao", label: "카카오 로그인", kind: "redirect", apiSlug: "kakao", tile: <LogoTile src={kakaoLogo} alt="카카오" flush /> },
  { id: "kakaopay", label: "카카오페이 인증", kind: "redirect", apiSlug: "kakaopay", tile: <LogoTile src={kakaoPayLogo} alt="카카오페이" flush /> },
  { id: "sms", label: "문자발송인증", kind: "sms", tile: <LogoTile src={smsLogo} alt="SMS" /> },
  { id: "email", label: "문자메일인증", kind: "email", tile: <LogoTile src={mailIcon} alt="문자메일인증" flush /> },
  { id: "skt", label: "SKT인증", kind: "carrier", portal: "skt", tile: <LogoTile src={sktLogo} alt="SKT" flush /> },
  { id: "kt", label: "KT인증", kind: "carrier", portal: "kt", tile: <LogoTile src={ktLogo} alt="KT" flush /> },
  { id: "lgu", label: "LG U+ 인증", kind: "carrier", portal: "lgu", tile: <LogoTile src={lguLogo} alt="LG U+" flush /> },
  { id: "naver-idverify", label: "네이버인증서", kind: "poll", apiSlug: "naver-idverify", tile: <LogoTile src={naverLogo} alt="네이버인증서" flush /> },
  { id: "danal", label: "PASS 본인인증", kind: "danal", tile: <LogoTile src={passLogo} alt="PASS" flush /> },
];

const EMAIL_CARRIER_OPTIONS: { value: "skt" | "kt" | "lgu"; label: string }[] = [
  { value: "skt", label: "SKT" },
  { value: "kt", label: "KT" },
  { value: "lgu", label: "LG U+" },
];

const CONSENTS: { title: string; body: string }[] = [
  {
    title: "개인정보 이용 동의",
    body:
      "본인확인 서비스 제공을 위해 아래와 같이 개인정보를 수집·이용합니다.\n" +
      "· 수집 항목: 이름, 생년월일, 성별, 휴대폰번호, 통신사, 내/외국인 정보, 연계정보(CI), 중복가입확인정보(DI)\n" +
      "· 이용 목적: 본인확인 및 실명 인증, 부정 이용 방지\n" +
      "· 보유·이용 기간: 본인확인 목적 달성 시 즉시 파기(관련 법령에 따라 필요한 경우 해당 기간 동안 보관)\n" +
      "귀하는 동의를 거부할 권리가 있으며, 동의를 거부하는 경우 본인확인 서비스 이용이 제한됩니다.",
  },
  {
    title: "제3자정보제공동의",
    body:
      "본인확인 서비스 제공을 위해 아래와 같이 개인정보를 제3자에게 제공합니다.\n" +
      "· 제공받는 자: 이동통신사(SKT/KT/LG U+) 및 본인확인기관\n" +
      "· 제공 항목: 이름, 생년월일, 성별, 휴대폰번호, 통신사, 내/외국인 정보\n" +
      "· 이용 목적: 휴대폰 명의 확인 및 본인확인\n" +
      "· 보유·이용 기간: 본인확인 목적 달성 시까지\n" +
      "귀하는 동의를 거부할 권리가 있으며, 동의를 거부하는 경우 본인확인 서비스 이용이 제한됩니다.",
  },
  {
    title: "고유식별정보처리동의",
    body:
      "본인확인 서비스 제공을 위해 아래 고유식별정보를 처리합니다.\n" +
      "· 처리 항목: 주민등록번호를 대체하는 연계정보(CI), 중복가입확인정보(DI)\n" +
      "· 처리 목적: 본인확인 및 동일인 식별\n" +
      "· 보유·이용 기간: 본인확인 목적 달성 시까지\n" +
      "귀하는 동의를 거부할 권리가 있으며, 동의를 거부하는 경우 본인확인 서비스 이용이 제한됩니다.",
  },
];

// ---------------------------------------------------------------------------
// 상태
// ---------------------------------------------------------------------------
type UPhase =
  | { kind: "idle" }
  | { kind: "requesting" }
  | { kind: "redirecting" }
  | { kind: "checking" }
  | { kind: "waiting_push"; sessionId: string; expiresAt: string }
  | { kind: "waiting_popup"; sessionId: string; expiresAt: string; slug: "naver" | "kakao" | "kakaopay" }
  | { kind: "sms_polling"; sessionId: string; expiresAt: Date; otp: string; targetPhone: string }
  | { kind: "email_polling"; sessionId: string; expiresAt: Date; code: string; targetEmail: string; lastError?: string | null }
  | { kind: "danal_waiting"; sessionId: string; verificationUrl: string; expiresAt: Date }
  | { kind: "verified_profile"; name: string; birthdate: string; gender: string | null; verifiedAt: string; nameSkipped?: boolean; memberType?: string; ci?: string | null }
  | { kind: "verified_simple"; label: string; verifiedAt: string }
  | {
      kind: "verified_danal";
      name: string;
      phone: string;
      carrier: string | null;
      birthdate: string | null;
      gender: string | null;
      verifiedAt: string;
    }
  | { kind: "mismatch" }
  | { kind: "cancelled" }
  | { kind: "expired" }
  | { kind: "error"; message: string };

// ---------------------------------------------------------------------------
// 헬퍼
// ---------------------------------------------------------------------------
async function apiFetch<T>(path: string, options: RequestInit): Promise<T> {
  const res = await fetch(path, options);
  const data = (await res.json()) as T & { error?: string };
  if (!res.ok) throw new Error((data as { error?: string }).error ?? `HTTP ${res.status}`);
  return data;
}

/** 성별 + 출생연도로 통신사 인증에 필요한 성별코드(1~4)를 도출한다. */
function deriveGenderDigit(birthdate: string, gender: "M" | "F"): string {
  const yr = parseInt(birthdate.slice(0, 4), 10);
  const before2000 = Number.isNaN(yr) ? true : yr < 2000;
  if (before2000) return gender === "M" ? "1" : "2";
  return gender === "M" ? "3" : "4";
}

function formatGender(gender: string | null): string | null {
  if (gender === "M" || gender === "male") return "남성";
  if (gender === "F" || gender === "female") return "여성";
  return null;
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

// ---------------------------------------------------------------------------
// PASS 직접 인증 버튼 (다이얼로그 없이 바로 팝업)
// ---------------------------------------------------------------------------
function DirectPassButton() {
  const { data: user } = useGetMe();
  const isAdmin = user?.isAdmin ?? false;
  const [phase, setPhase] = useState<"idle" | "loading" | "waiting" | "done" | "error">("idle");
  const [manualKey, setManualKey] = useState("");
  const pollRef = useRef<ReturnType<typeof setInterval> | null>(null);

  useEffect(() => () => { if (pollRef.current) clearInterval(pollRef.current); }, []);

  const getHeaders = (): Record<string, string> | null => {
    if (isAdmin) {
      const token = localStorage.getItem("verifyme_token");
      return token ? { Authorization: `Bearer ${token}` } : null;
    }
    const key = manualKey.trim();
    return key ? { "X-API-Key": key } : null;
  };

  const handleClick = async () => {
    const headers = getHeaders();
    if (!headers) { setPhase("error"); return; }
    const pw = window.open("about:blank", "_blank", "noopener,width=480,height=760");
    setPhase("loading");
    try {
      const res = await apiFetch<{ sessionId: string; verificationUrl: string; expiresAt: string }>(
        `/api/v1/verify/danal/request`,
        { method: "POST", headers: { ...headers, "Content-Type": "application/json" }, body: JSON.stringify({}) },
      );
      if (pw && !pw.closed) {
        pw.location.href = res.verificationUrl;
      } else {
        window.open(res.verificationUrl, "_blank", "noopener,width=480,height=760");
      }
      setPhase("waiting");
      const expiresAt = new Date(res.expiresAt);
      pollRef.current = setInterval(async () => {
        try {
          const s = await apiFetch<{ status: string }>(
            `/api/v1/verify/danal/status/${res.sessionId}`,
            { headers },
          );
          const eff = s.status === "pending" && new Date() > expiresAt ? "expired" : s.status;
          if (eff !== "pending") {
            clearInterval(pollRef.current!);
            pollRef.current = null;
            setPhase(eff === "verified" ? "done" : "error");
          }
        } catch { /* transient */ }
      }, 2000);
    } catch {
      try { pw?.close(); } catch { /* noop */ }
      setPhase("error");
    }
  };

  const reset = () => {
    if (pollRef.current) { clearInterval(pollRef.current); pollRef.current = null; }
    setPhase("idle");
  };

  const busy = phase === "loading" || phase === "waiting";

  return (
    <div className="space-y-2">
      {!isAdmin && phase === "idle" && (
        <div className="space-y-1">
          <label className="text-xs font-medium text-muted-foreground">API 키</label>
          <Input
            type="password"
            placeholder="vm_live_••••••••"
            value={manualKey}
            onChange={(e) => setManualKey(e.target.value)}
            className="h-8 font-mono text-sm"
          />
        </div>
      )}
      <Button
        onClick={busy ? undefined : () => { void handleClick(); }}
        disabled={busy}
        className="gap-2 border-0 text-white"
        style={{ backgroundColor: "#f04452" }}
      >
        {phase === "loading" ? (
          <Loader2 className="h-4 w-4 animate-spin" />
        ) : (
          <img src={passLogo} alt="PASS" className="h-5 w-5 rounded object-contain" />
        )}
        PASS 본인인증
      </Button>
      {phase === "waiting" && (
        <p className="flex items-center gap-1 text-sm text-muted-foreground">
          <Loader2 className="h-3 w-3 animate-spin" /> 새 창에서 PASS 인증을 완료해주세요
        </p>
      )}
      {phase === "done" && (
        <p className="flex items-center gap-1 text-sm font-medium text-emerald-600">
          <CheckCircle2 className="h-4 w-4" /> 인증 완료
          <button type="button" onClick={reset} className="ml-1 text-xs text-muted-foreground underline">다시</button>
        </p>
      )}
      {phase === "error" && (
        <p className="flex items-center gap-1 text-sm text-destructive">
          <XCircle className="h-4 w-4" /> 오류 발생
          <button type="button" onClick={reset} className="ml-1 text-xs text-muted-foreground underline">다시</button>
        </p>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// 메인 섹션
// ---------------------------------------------------------------------------
export function UnifiedVerifySection() {
  const search = useSearch();
  const [, setLocation] = useLocation();

  const { data: user } = useGetMe();
  const isAdmin = user?.isAdmin ?? false;
  // 네이버/카카오 "팝업 창" 로그인 흐름은 아직 테스트 계정에만 노출한다.
  const isTestUser = user?.email === "daniel@dotname.co.kr";

  const [open, setOpen] = useState(false);
  const [selectedId, setSelectedId] = useState<string>("naver");

  // 공통 폼
  const [name, setName] = useState("");
  const [phone, setPhone] = useState("");
  const [birthdate, setBirthdate] = useState("");
  const [gender, setGender] = useState<"M" | "F" | "">("");
  const [carrier, setCarrier] = useState<CarrierCode>("kt");
  const [emailCarrier, setEmailCarrier] = useState<"skt" | "kt" | "lgu">("skt");
  const [manualKey, setManualKey] = useState("");

  // 동의
  const [consents, setConsents] = useState<[boolean, boolean, boolean]>([false, false, false]);
  const consentsOk = consents.every(Boolean);

  // 비-통신사 플로우 상태
  const [uPhase, setUPhase] = useState<UPhase>({ kind: "idle" });
  const pollRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const stopPoll = useCallback(() => {
    if (pollRef.current) { clearInterval(pollRef.current); pollRef.current = null; }
  }, []);
  useEffect(() => () => stopPoll(), [stopPoll]);

  // 네이버/카카오 팝업 창 로그인 흐름에서 열어둔 팝업 참조 (완료 시 강제로 닫기 위함)
  const popupRef = useRef<Window | null>(null);
  const closePopup = useCallback(() => {
    try { popupRef.current?.close(); } catch { /* cross-origin이어도 close()는 허용됨 */ }
    popupRef.current = null;
  }, []);
  useEffect(() => () => closePopup(), [closePopup]);

  const method = METHODS.find((m) => m.id === selectedId)!;
  const isCarrier = method.kind === "carrier";

  // 인증 헤더 getter -----------------------------------------------------------
  const jwtHeaders = useCallback((): Record<string, string> | null => {
    const token = localStorage.getItem("verifyme_token");
    return token ? { Authorization: `Bearer ${token}` } : null;
  }, []);

  const apiKeyHeaders = useCallback((): Record<string, string> | null => {
    if (isAdmin) {
      const token = localStorage.getItem("verifyme_token");
      return token ? { Authorization: `Bearer ${token}` } : null;
    }
    const key = manualKey.trim();
    return key ? { "X-API-Key": key } : null;
  }, [isAdmin, manualKey]);

  const carrierFlow = useCarrierFlow(apiKeyHeaders);

  // 방식 전환 시 진행 중 상태 초기화 + 통신사 기본값 설정 --------------------------
  const carrierOptions =
    method.portal === "kt" ? KT_CARRIER_OPTIONS
      : method.portal === "lgu" ? LGU_CARRIER_OPTIONS
        : method.portal === "skt" ? SKT_CARRIER_OPTIONS
          : [];

  const selectMethod = (id: string) => {
    if (id === selectedId) return;
    stopPoll();
    closePopup();
    carrierFlow.reset();
    setUPhase({ kind: "idle" });
    setSelectedId(id);
    const next = METHODS.find((m) => m.id === id);
    if (next?.portal) {
      const opts = next.portal === "kt" ? KT_CARRIER_OPTIONS
        : next.portal === "lgu" ? LGU_CARRIER_OPTIONS
          : SKT_CARRIER_OPTIONS;
      setCarrier(opts[0]!.value);
    }
  };

  // 리디렉션 복귀 처리 (마운트 시 1회) ------------------------------------------
  useEffect(() => {
    const params = new URLSearchParams(search);
    const m = params.get("method");
    const result = params.get("naver_result");
    if (!m || !["naver", "kakao", "kakaopay"].includes(m) || !result) return;
    const sessionId = params.get("sessionId");

    setSelectedId(m);
    setOpen(true);
    setLocation("/dashboard?tab=unified", { replace: true });

    if (result === "expired") { setUPhase({ kind: "expired" }); return; }
    if (result === "mismatch") { setUPhase({ kind: "mismatch" }); return; }
    if (result === "error" || !sessionId) {
      setUPhase({ kind: "error", message: "인증 중 오류가 발생했습니다." });
      return;
    }

    const headers = jwtHeaders();
    if (!headers) { setUPhase({ kind: "error", message: "로그인이 필요합니다." }); return; }

    setUPhase({ kind: "checking" });
    apiFetch<{
      status: string;
      name: string | null;
      birthdate: string | null;
      gender: string | null;
      verifiedAt: string | null;
      nameSkipped?: boolean | null;
      memberType?: string | null;
      ci?: string | null;
    }>(`/api/v1/verify/${m}/status/${sessionId}`, { headers })
      .then((data) => {
        if (data.status === "verified") {
          setUPhase({
            kind: "verified_profile",
            name: data.name ?? "",
            birthdate: data.birthdate ?? "",
            gender: data.gender ?? null,
            verifiedAt: data.verifiedAt ?? new Date().toISOString(),
            nameSkipped: !!data.nameSkipped,
            memberType: data.memberType ?? undefined,
            ci: data.ci ?? null,
          });
        } else if (data.status === "expired") {
          setUPhase({ kind: "expired" });
        } else {
          setUPhase({ kind: "mismatch" });
        }
      })
      .catch((err: unknown) =>
        setUPhase({ kind: "error", message: err instanceof Error ? err.message : "확인 중 오류" }),
      );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // 네이버 본인인증 폴링 (waiting_push) ----------------------------------------
  useEffect(() => {
    if (uPhase.kind !== "waiting_push") return;
    const { sessionId, expiresAt } = uPhase;
    const headers = jwtHeaders();
    if (!headers) { setUPhase({ kind: "error", message: "로그인이 필요합니다." }); return; }

    let cancelled = false;
    const tick = async () => {
      if (cancelled) return;
      if (new Date() > new Date(expiresAt)) { setUPhase({ kind: "expired" }); return; }
      try {
        const data = await apiFetch<{
          status: string;
          name: string | null;
          birthdate: string | null;
          gender: string | null;
          verifiedAt: string | null;
          error: string | null;
        }>(`/api/v1/verify/naver-idverify/status/${sessionId}`, { headers });
        if (cancelled) return;
        if (data.status === "verified") {
          setUPhase({
            kind: "verified_profile",
            name: data.name ?? "",
            birthdate: data.birthdate ?? "",
            gender: data.gender ?? null,
            verifiedAt: data.verifiedAt ?? new Date().toISOString(),
          });
        } else if (data.status === "expired") {
          setUPhase({ kind: "expired" });
        } else if (data.status === "failed") {
          setUPhase(data.error === "USER_CANCELLED" ? { kind: "cancelled" } : { kind: "mismatch" });
        }
      } catch (err: unknown) {
        if (!cancelled) setUPhase({ kind: "error", message: err instanceof Error ? err.message : "확인 중 오류" });
      }
    };
    void tick();
    const interval = setInterval(() => void tick(), 3000);
    return () => { cancelled = true; clearInterval(interval); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [uPhase.kind === "waiting_push" ? uPhase.sessionId : null]);

  // 네이버/카카오 팝업 창 로그인 폴링 (waiting_popup) ---------------------------
  useEffect(() => {
    if (uPhase.kind !== "waiting_popup") return;
    const { sessionId, expiresAt, slug } = uPhase;
    const headers = jwtHeaders();
    if (!headers) { setUPhase({ kind: "error", message: "로그인이 필요합니다." }); return; }

    let cancelled = false;
    const tick = async () => {
      if (cancelled) return;
      if (new Date() > new Date(expiresAt)) { closePopup(); setUPhase({ kind: "expired" }); return; }
      try {
        const data = await apiFetch<{
          status: string;
          name: string | null;
          birthdate: string | null;
          gender: string | null;
          verifiedAt: string | null;
          nameSkipped?: boolean | null;
          memberType?: string | null;
        }>(`/api/v1/verify/${slug}/status/${sessionId}`, { headers });
        if (cancelled) return;
        if (data.status === "verified") {
          closePopup();
          setUPhase({
            kind: "verified_profile",
            name: data.name ?? "",
            birthdate: data.birthdate ?? "",
            gender: data.gender ?? null,
            verifiedAt: data.verifiedAt ?? new Date().toISOString(),
            nameSkipped: !!data.nameSkipped,
            memberType: data.memberType ?? undefined,
          });
          return;
        }
        if (data.status === "expired") { closePopup(); setUPhase({ kind: "expired" }); return; }
        if (data.status === "failed") { closePopup(); setUPhase({ kind: "mismatch" }); return; }
        // 아직 pending — 사용자가 결과 없이 팝업을 직접 닫았는지 확인한다.
        if (popupRef.current && popupRef.current.closed) {
          popupRef.current = null;
          setUPhase({ kind: "cancelled" });
        }
      } catch {
        /* 일시적 네트워크 오류 — 계속 폴링 */
      }
    };
    void tick();
    const interval = setInterval(() => void tick(), 2000);
    return () => { cancelled = true; clearInterval(interval); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [uPhase.kind === "waiting_popup" ? uPhase.sessionId : null]);

  // 플로우 시작 ----------------------------------------------------------------
  const startSms = useCallback(async () => {
    const headers = apiKeyHeaders();
    if (!headers) { setUPhase({ kind: "error", message: "API 키가 필요합니다." }); return; }
    stopPoll();
    setUPhase({ kind: "requesting" });
    try {
      const res = await smsVerifyRequest({ phone }, { headers });
      const expiresAt = new Date(res.expiresAt);
      setUPhase({ kind: "sms_polling", sessionId: res.sessionId, expiresAt, otp: res.otp, targetPhone: res.targetPhone });
      pollRef.current = setInterval(async () => {
        try {
          const s = await smsVerifyStatus(res.sessionId, { headers });
          const eff = s.status === "pending" && new Date() > expiresAt ? "expired" : s.status;
          if (eff === "verified") {
            stopPoll();
            setUPhase({ kind: "verified_simple", label: `휴대폰번호 ${s.phone}`, verifiedAt: s.verifiedAt ?? new Date().toISOString() });
          } else if (eff === "expired") {
            stopPoll();
            setUPhase({ kind: "expired" });
          } else if (eff === "failed") {
            stopPoll();
            setUPhase({
              kind: "error",
              message: s.error === "WEB_SENDER"
                ? "핸드폰에서 보낸 문자가 아닙니다. Web발신 문자는 인증에 사용할 수 없습니다."
                : "인증에 실패했습니다.",
            });
          }
        } catch { /* transient */ }
      }, 2000);
    } catch (err: unknown) {
      setUPhase({ kind: "error", message: err instanceof Error ? err.message : "알 수 없는 오류" });
    }
  }, [phone, apiKeyHeaders, stopPoll]);

  const startEmail = useCallback(async () => {
    const headers = apiKeyHeaders();
    if (!headers) { setUPhase({ kind: "error", message: "API 키가 필요합니다." }); return; }
    stopPoll();
    setUPhase({ kind: "requesting" });
    try {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const res = await (emailVerifyRequest as any)({ phone, carrier: emailCarrier }, { headers });
      const expiresAt = new Date(res.expiresAt);
      setUPhase({
        kind: "email_polling",
        sessionId: res.sessionId,
        expiresAt,
        code: res.code ?? "",
        targetEmail: res.targetEmail ?? "",
      });
      pollRef.current = setInterval(async () => {
        try {
          const s = await emailVerifyStatus(res.sessionId, { headers });
          const eff = s.status === "pending" && new Date() > expiresAt ? "expired" : s.status;
          if (eff === "verified") {
            stopPoll();
            setUPhase({ kind: "verified_simple", label: `휴대폰번호 ${s.phone}`, verifiedAt: s.verifiedAt ?? new Date().toISOString() });
          } else if (eff === "expired") {
            stopPoll();
            setUPhase({ kind: "expired" });
          } else {
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            const lastError = (s as any).lastError ?? null;
            setUPhase((prev) => (prev.kind === "email_polling" ? { ...prev, lastError } : prev));
          }
        } catch { /* transient */ }
      }, 2000);
    } catch (err: unknown) {
      setUPhase({ kind: "error", message: err instanceof Error ? err.message : "알 수 없는 오류" });
    }
  }, [phone, emailCarrier, apiKeyHeaders, stopPoll]);

  const startDanal = useCallback(async (preWin?: Window | null) => {
    const headers = apiKeyHeaders();
    if (!headers) {
      try { preWin?.close(); } catch { /* noop */ }
      setUPhase({ kind: "error", message: "API 키가 필요합니다." });
      return;
    }
    stopPoll();
    setUPhase({ kind: "requesting" });
    try {
      const res = await apiFetch<{ sessionId: string; verificationUrl: string; expiresAt: string }>(
        `/api/v1/verify/danal/request`,
        { method: "POST", headers: { ...headers, "Content-Type": "application/json" }, body: JSON.stringify({}) },
      );
      const expiresAt = new Date(res.expiresAt);
      if (preWin && !preWin.closed) {
        preWin.location.href = res.verificationUrl;
      } else {
        window.open(res.verificationUrl, "_blank", "noopener,noreferrer,width=480,height=760");
      }
      setUPhase({ kind: "danal_waiting", sessionId: res.sessionId, verificationUrl: res.verificationUrl, expiresAt });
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
            setUPhase({
              kind: "verified_danal",
              name: s.name ?? "",
              phone: s.phone ?? "",
              carrier: s.carrier ?? null,
              birthdate: s.birthdate ?? null,
              gender: s.gender ?? null,
              verifiedAt: s.verifiedAt ?? new Date().toISOString(),
            });
          } else if (eff === "expired") {
            stopPoll();
            setUPhase({ kind: "expired" });
          } else if (eff === "failed") {
            stopPoll();
            setUPhase({ kind: "mismatch" });
          }
        } catch { /* transient */ }
      }, 2000);
    } catch (err: unknown) {
      setUPhase({ kind: "error", message: err instanceof Error ? err.message : "알 수 없는 오류" });
    }
  }, [apiKeyHeaders, stopPoll]);

  const startNaverKakao = useCallback(async (slug: "naver" | "kakao" | "kakaopay", popupWin?: Window | null) => {
    const headers = jwtHeaders();
    if (!headers) {
      try { popupWin?.close(); } catch { /* noop */ }
      setUPhase({ kind: "error", message: "로그인이 필요합니다." });
      return;
    }
    const usePopup = !!popupWin && !popupWin.closed;
    if (usePopup) popupRef.current = popupWin!;
    setUPhase({ kind: "requesting" });
    try {
      const res = await apiFetch<{ authUrl: string; sessionId: string; expiresAt: string }>(
        `/api/v1/verify/${slug}/start`,
        {
          method: "POST",
          headers: { ...headers, "Content-Type": "application/json" },
          body: JSON.stringify({ name, phone, birthdate, gender, returnTab: "unified", popup: usePopup }),
        },
      );
      if (usePopup) {
        popupWin!.location.href = res.authUrl;
        setUPhase({ kind: "waiting_popup", sessionId: res.sessionId, expiresAt: res.expiresAt, slug });
      } else {
        setUPhase({ kind: "redirecting" });
        window.location.href = res.authUrl;
      }
    } catch (err: unknown) {
      closePopup();
      setUPhase({ kind: "error", message: err instanceof Error ? err.message : "알 수 없는 오류" });
    }
  }, [name, phone, birthdate, gender, jwtHeaders, closePopup]);

  const startIdverify = useCallback(async () => {
    const headers = jwtHeaders();
    if (!headers) { setUPhase({ kind: "error", message: "로그인이 필요합니다." }); return; }
    setUPhase({ kind: "requesting" });
    try {
      const res = await apiFetch<{ sessionId: string; status: string; expiresAt: string }>(
        `/api/v1/verify/naver-idverify/start`,
        {
          method: "POST",
          headers: { ...headers, "Content-Type": "application/json" },
          body: JSON.stringify({ name, phone, birthdate, gender }),
        },
      );
      setUPhase({ kind: "waiting_push", sessionId: res.sessionId, expiresAt: res.expiresAt });
    } catch (err: unknown) {
      setUPhase({ kind: "error", message: err instanceof Error ? err.message : "알 수 없는 오류" });
    }
  }, [name, phone, birthdate, gender, jwtHeaders]);

  // 유효성 --------------------------------------------------------------------
  const phoneOk = phone.replace(/\D/g, "").length >= 10;
  const birthOk = /^\d{8}$/.test(birthdate);
  const genderOk = gender === "M" || gender === "F";
  const nameOk = name.trim().length > 0;

  const canSubmit =
    method.kind === "sms" ? phoneOk
      : method.kind === "email" ? phoneOk && !!emailCarrier
        : method.kind === "carrier" ? nameOk && phoneOk && birthOk && genderOk && !!carrier
          : method.kind === "danal" ? true
            : /* redirect / poll */ nameOk && phoneOk && birthOk && genderOk;

  const canRequest = consentsOk && canSubmit;

  const onRequest = () => {
    if (!canRequest) return;
    switch (method.kind) {
      case "carrier":
        void carrierFlow.startVerify({
          name: name.trim(),
          birthdate: toYYMMDD(birthdate),
          genderDigit: deriveGenderDigit(birthdate, gender as "M" | "F"),
          carrier,
          phone,
          portal: method.portal,
        });
        break;
      case "sms": void startSms(); break;
      case "email": void startEmail(); break;
      case "danal": {
        // noopener를 쓰면 반환값이 null이 되어 location.href 설정 불가.
        // verificationUrl은 우리 도메인이므로 noopener 없이도 안전하다.
        const pw = window.open("", "_blank", "width=480,height=760");
        void startDanal(pw);
        break;
      }
      case "poll": void startIdverify(); break;
      case "redirect": {
        const slug = method.apiSlug as "naver" | "kakao" | "kakaopay";
        if (isTestUser) {
          // 팝업 차단을 피하려면 window.open()을 클릭 핸들러 안에서 동기적으로 호출해야 한다.
          // 네이버/카카오 QR 페이지가 충분히 표시되도록 높이를 700으로 늘린다.
          const popupWin = window.open("about:blank", "verifyme_oauth_popup", "width=480,height=700");
          void startNaverKakao(slug, popupWin);
        } else {
          void startNaverKakao(slug, null);
        }
        break;
      }
    }
  };

  const resetFlow = () => {
    stopPoll();
    closePopup();
    carrierFlow.reset();
    setUPhase({ kind: "idle" });
  };

  const handleOpenChange = (next: boolean) => {
    setOpen(next);
    if (!next) {
      resetFlow();
      setConsents([false, false, false]);
    }
  };

  // 폼 vs 결과 화면 판단 --------------------------------------------------------
  const showForm = isCarrier ? carrierFlow.phase.kind === "idle" : uPhase.kind === "idle";
  const needsGender = method.kind === "redirect" || method.kind === "poll" || method.kind === "carrier";
  const needsNameBirth = needsGender; // sms/email 는 이름/생년월일 불필요
  const showApiKeyInput =
    !isAdmin &&
    (method.kind === "carrier" || method.kind === "sms" || method.kind === "email" || method.kind === "danal");

  return (
    <div className="space-y-4">
      <p className="text-sm text-muted-foreground">
        정부24 간편인증 화면처럼, 9가지 인증 방식을 하나의 팝업에서 선택해 테스트할 수 있습니다.
      </p>
      <div className="flex flex-wrap items-start gap-3">
        <Button onClick={() => setOpen(true)} className="gap-2">
          <ShieldCheck className="h-4 w-4" /> 통합 인증 테스트 열기
        </Button>
        <DirectPassButton />
      </div>

      <Dialog open={open} onOpenChange={handleOpenChange}>
        <DialogContent
          className="max-w-2xl overflow-hidden gap-0 p-0 [&>button]:text-white/80 [&>button]:hover:text-white"
        >
          {/* 헤더 (정부24 스타일 네이비 바) */}
          <div className="flex items-center justify-between px-6 py-4" style={{ backgroundColor: "#1b2a4a" }}>
            <DialogTitle className="text-xl font-bold tracking-tight text-white">간편인증</DialogTitle>
            <span className="text-sm font-bold text-white/90">verify<span className="text-sky-300">.me</span></span>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-[240px_360px]">
            {/* 좌측: 인증 방식 그리드 */}
            <div className="border-b border-border p-4 md:border-b-0 md:border-r">
              <p className="mb-3 flex items-center gap-2 text-sm font-semibold text-foreground">
                <ShieldCheck className="h-4 w-4 text-primary" /> 인증 방식
              </p>
              <div className="grid grid-cols-2 gap-x-2 gap-y-4">
                {METHODS.map((m) => {
                  const active = m.id === selectedId;
                  return (
                    <button
                      key={m.id}
                      type="button"
                      onClick={() => selectMethod(m.id)}
                      className={`flex flex-col items-center gap-1.5 rounded-lg p-1.5 transition-colors ${
                        active ? "bg-primary/10 ring-2 ring-primary" : "hover:bg-muted"
                      }`}
                    >
                      {m.tile}
                      <span className="text-center text-xs font-semibold leading-tight tracking-tight text-foreground">
                        {m.label}
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>

            {/* 우측: 입력 폼 / 결과 */}
            <div className="max-h-[85vh] space-y-3 overflow-y-auto p-5">
              {showApiKeyInput && (
                <div className="space-y-1">
                  <label className="text-xs font-medium text-muted-foreground">API 키</label>
                  <Input
                    type="password"
                    placeholder="vm_live_••••••••"
                    value={manualKey}
                    onChange={(e) => setManualKey(e.target.value)}
                    className="h-8 font-mono text-sm"
                  />
                </div>
              )}

              {showForm ? (
                <>
                  {/* 본인인증 정보 입력 */}
                  <div className="space-y-2 rounded-lg border border-border p-3">
                    <p className="text-sm font-semibold text-foreground">본인인증 정보 입력</p>

                    {needsNameBirth && (
                      <div className="grid grid-cols-2 gap-2">
                        <div className="space-y-1">
                          <label className="text-xs font-medium text-muted-foreground">이름</label>
                          <Input className="h-8" value={name} onChange={(e) => setName(e.target.value)} placeholder="홍길동" />
                        </div>
                        <div className="space-y-1">
                          <label className="text-xs font-medium text-muted-foreground">생년월일</label>
                          <Input
                            className="h-8 font-mono"
                            value={birthdate}
                            onChange={(e) => setBirthdate(e.target.value.replace(/[^0-9]/g, ""))}
                            placeholder="19900101"
                            maxLength={8}
                          />
                        </div>
                      </div>
                    )}

                    {method.kind === "danal" ? (
                      <p className="text-xs text-muted-foreground">
                        이름·생년월일·휴대폰번호·통신사는 포트원 인증창에서 직접 입력합니다.
                        "인증 요청"을 누르면 새 창으로 인증 페이지가 열립니다.
                      </p>
                    ) : (
                      <div className="space-y-1">
                        <label className="text-xs font-medium text-muted-foreground">휴대폰번호</label>
                        <Input
                          className="h-8 font-mono"
                          value={phone}
                          onChange={(e) => setPhone(e.target.value.replace(/[^0-9]/g, ""))}
                          placeholder="01012345678"
                          maxLength={11}
                        />
                      </div>
                    )}

                    {needsGender && (
                      <div className={method.kind === "carrier" ? "grid grid-cols-2 gap-2" : ""}>
                        <div className="space-y-1">
                          <label className="text-xs font-medium text-muted-foreground">성별</label>
                          <div className="flex gap-1.5">
                            {(["M", "F"] as const).map((g) => (
                              <button
                                key={g}
                                type="button"
                                onClick={() => setGender(g)}
                                className={`h-8 flex-1 rounded-md border text-sm font-medium transition-colors ${
                                  gender === g
                                    ? "border-primary bg-primary/10 text-primary"
                                    : "border-border text-muted-foreground hover:text-foreground"
                                }`}
                              >
                                {g === "M" ? "남성" : "여성"}
                              </button>
                            ))}
                          </div>
                        </div>

                        {/* 통신사 선택 (KT/LG/SK) */}
                        {method.kind === "carrier" && (
                          <div className="space-y-1">
                            <label className="text-xs font-medium text-muted-foreground">통신사</label>
                            <select
                              value={carrier}
                              onChange={(e) => setCarrier(e.target.value as CarrierCode)}
                              className="h-8 w-full rounded-md border border-border bg-background px-2 text-sm"
                            >
                              {carrierOptions.map((o) => (
                                <option key={o.value} value={o.value}>{o.label}</option>
                              ))}
                            </select>
                          </div>
                        )}
                      </div>
                    )}

                    {/* 통신사 선택 (이메일) */}
                    {method.kind === "email" && (
                      <div className="space-y-1">
                        <label className="text-xs font-medium text-muted-foreground">통신사</label>
                        <div className="flex gap-1.5">
                          {EMAIL_CARRIER_OPTIONS.map((o) => (
                            <button
                              key={o.value}
                              type="button"
                              onClick={() => setEmailCarrier(o.value)}
                              className={`h-8 flex-1 rounded-md border text-sm font-medium transition-colors ${
                                emailCarrier === o.value
                                  ? "border-primary bg-primary text-primary-foreground"
                                  : "border-border bg-background text-foreground hover:bg-muted"
                              }`}
                            >
                              {o.label}
                            </button>
                          ))}
                        </div>
                      </div>
                    )}
                  </div>

                  {/* 서비스 이용에 대한 동의 */}
                  <div className="space-y-1.5 rounded-lg border border-border p-3">
                    <div className="flex items-center justify-between">
                      <p className="text-sm font-semibold text-foreground">서비스 이용에 대한 동의</p>
                      <label className="flex cursor-pointer items-center gap-2 text-sm font-medium">
                        <Checkbox
                          checked={consentsOk}
                          onCheckedChange={(v) => setConsents([!!v, !!v, !!v])}
                        />
                        전체동의
                      </label>
                    </div>
                    <div className="space-y-1.5">
                      {CONSENTS.map((c, i) => (
                        <Collapsible key={c.title} className="rounded-md border border-border/70">
                          <div className="flex items-center justify-between px-3 py-1.5">
                            <label className="flex cursor-pointer items-center gap-2 text-sm">
                              <Checkbox
                                checked={consents[i]}
                                onCheckedChange={(v) =>
                                  setConsents((prev) => {
                                    const next = [...prev] as [boolean, boolean, boolean];
                                    next[i] = !!v;
                                    return next;
                                  })
                                }
                              />
                              {c.title}
                            </label>
                            <CollapsibleTrigger className="flex items-center gap-1 rounded border border-border px-2 py-0.5 text-xs text-muted-foreground hover:bg-muted [&[data-state=open]>svg]:rotate-180">
                              보기 <ChevronDown className="h-3 w-3 transition-transform" />
                            </CollapsibleTrigger>
                          </div>
                          <CollapsibleContent>
                            <p className="whitespace-pre-line border-t border-border/70 px-3 py-2 text-xs leading-relaxed text-muted-foreground">
                              {c.body}
                            </p>
                          </CollapsibleContent>
                        </Collapsible>
                      ))}
                    </div>
                  </div>
                </>
              ) : (
                <div className="space-y-4">
                  <p className="text-sm font-semibold text-foreground">{method.label}</p>

                  {isCarrier ? (
                    <CarrierResultViews
                      phase={carrierFlow.phase}
                      otp={carrierFlow.otp}
                      setOtp={carrierFlow.setOtp}
                      shot={carrierFlow.shot}
                      reset={carrierFlow.reset}
                      confirmOtp={carrierFlow.confirmOtp}
                      portalLabel={method.label}
                      formName={name}
                      formPhone={phone}
                      formCarrierLabel={carrierOptions.find((o) => o.value === carrier)?.label ?? carrier}
                    />
                  ) : (
                    <GenericResult phase={uPhase} onReset={resetFlow} />
                  )}
                </div>
              )}
            </div>
          </div>

          {/* 하단 버튼 바 (닫기 / 인증 요청) */}
          <div className="flex border-t border-border">
            <button
              type="button"
              onClick={() => handleOpenChange(false)}
              className="flex-1 py-3.5 text-sm font-semibold text-foreground hover:bg-muted"
            >
              닫기
            </button>
            <button
              type="button"
              onClick={onRequest}
              disabled={!showForm || !canRequest}
              className="flex-[2] py-3.5 text-sm font-semibold text-white transition-colors disabled:cursor-not-allowed disabled:opacity-50"
              style={{ backgroundColor: "#1f9be0" }}
            >
              인증 요청
            </button>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}

// ---------------------------------------------------------------------------
// 결과 뷰 (네이버/카카오/네이버본인인증/SMS/이메일)
// ---------------------------------------------------------------------------
function GenericResult({ phase, onReset }: { phase: UPhase; onReset: () => void }) {
  if (phase.kind === "requesting") {
    return (
      <div className="flex items-center gap-2 rounded-lg border border-border bg-muted/30 p-4 text-sm">
        <Loader2 className="h-4 w-4 animate-spin text-primary" /> 인증 요청을 처리하고 있습니다…
      </div>
    );
  }
  if (phase.kind === "redirecting") {
    return (
      <div className="flex items-center gap-2 rounded-lg border border-border bg-muted/30 p-4 text-sm">
        <ExternalLink className="h-4 w-4 text-primary" /> 인증 페이지로 이동 중입니다…
      </div>
    );
  }
  if (phase.kind === "checking") {
    return (
      <div className="flex items-center gap-2 rounded-lg border border-border bg-muted/30 p-4 text-sm">
        <Loader2 className="h-4 w-4 animate-spin text-primary" /> 인증 결과를 확인하고 있습니다…
      </div>
    );
  }
  if (phase.kind === "waiting_push") {
    return (
      <div className="space-y-2 rounded-lg border border-primary/30 bg-primary/5 p-4">
        <div className="flex items-center gap-2 text-sm font-medium text-primary">
          <Loader2 className="h-4 w-4 animate-spin" /> 네이버앱에서 인증을 완료해주세요
          <Countdown expiresAt={new Date(phase.expiresAt)} />
        </div>
        <p className="text-xs text-muted-foreground">
          네이버앱에 전송된 인증 요청을 인증서로 완료하면 자동으로 결과가 표시됩니다.
        </p>
      </div>
    );
  }
  if (phase.kind === "waiting_popup") {
    return (
      <div className="space-y-2 rounded-lg border border-primary/30 bg-primary/5 p-4">
        <div className="flex items-center gap-2 text-sm font-medium text-primary">
          <Loader2 className="h-4 w-4 animate-spin" /> 팝업 창에서 로그인을 완료해주세요
          <Countdown expiresAt={new Date(phase.expiresAt)} />
        </div>
        <p className="text-xs text-muted-foreground">
          새로 열린 팝업 창에서 로그인을 완료하면 이 창에서 자동으로 결과가 표시됩니다.
          팝업이 보이지 않으면 브라우저의 팝업 차단을 확인해주세요.
        </p>
        {(phase.slug === "kakao" || phase.slug === "naver" || phase.slug === "kakaopay") && (
          <div className="mt-2 space-y-1.5 rounded-md border border-amber-500/30 bg-amber-500/10 p-3">
            <p className="flex items-center gap-1.5 text-xs font-semibold text-amber-700 dark:text-amber-400">
              <QrCode className="h-3.5 w-3.5" /> QR코드로 로그인하세요
            </p>
            {phase.slug === "kakao" && (
              <p className="text-xs leading-relaxed text-amber-800/90 dark:text-amber-300/90">
                팝업 창에 QR코드가 표시됩니다. 휴대폰 카카오톡 앱을 열어{" "}
                <b>더보기(•••) → QR코드 스캔</b>으로 촬영하면 비밀번호 입력 없이 바로 로그인됩니다.
              </p>
            )}
            {phase.slug === "naver" && (
              <p className="text-xs leading-relaxed text-amber-800/90 dark:text-amber-300/90">
                팝업 창에 QR코드가 표시됩니다. 휴대폰 네이버 앱을 열어{" "}
                <b>우측 하단 ≡ → QR코드</b>로 촬영하거나, 기기의 카메라 앱으로 스캔하면 로그인됩니다.
              </p>
            )}
            {phase.slug === "kakaopay" && (
              <p className="text-xs leading-relaxed text-amber-800/90 dark:text-amber-300/90">
                팝업 창에 QR코드가 표시됩니다.{" "}
                <b>휴대폰 카메라 앱</b>으로 스캔하거나, 카카오톡 앱을 열어{" "}
                <b>더보기(•••) → QR코드 스캔</b>으로 촬영하면 카카오페이 인증 화면이 열립니다.
                <br />
                <span className="text-amber-700/70 dark:text-amber-400/70">
                  ※ 카카오페이 앱의 자체 QR 스캐너는 동작하지 않습니다.
                </span>
              </p>
            )}
          </div>
        )}
      </div>
    );
  }
  if (phase.kind === "sms_polling") {
    return (
      <div className="space-y-3 rounded-lg border border-border bg-muted/30 p-4">
        <div className="flex items-center gap-2 text-sm font-medium">
          <Loader2 className="h-4 w-4 animate-spin text-primary" /> SMS 수신 확인 중…
          <Countdown expiresAt={phase.expiresAt} />
        </div>
        <div className="space-y-1">
          <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">인증번호</p>
          <span className="font-mono text-3xl font-bold tracking-[0.3em]">{phase.otp}</span>
        </div>
        <div className="space-y-1">
          <p className="text-sm text-foreground">문자 앱에서 받는 번호</p>
          <span className="block font-mono text-3xl font-extrabold tracking-wide text-primary">
            {formatPhoneDisplay(phase.targetPhone)}
          </span>
          <p className="text-sm text-foreground">로 위 인증번호를 발송하세요.</p>
        </div>
      </div>
    );
  }
  if (phase.kind === "email_polling") {
    return (
      <div className="space-y-3 rounded-lg border border-border bg-muted/30 p-4">
        <div className="flex items-center gap-2 text-sm font-medium">
          <Loader2 className="h-4 w-4 animate-spin text-primary" /> 수신 확인 중…
          <Countdown expiresAt={phase.expiresAt} />
        </div>
        <div className="rounded-md border border-primary/20 bg-primary/5 p-3 text-center">
          <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">문자 본문에 입력할 인증코드</p>
          <span className="font-mono text-3xl font-bold tracking-widest text-primary">{phase.code}</span>
        </div>
        <div className="space-y-1">
          <p className="text-sm text-foreground">문자 앱에서 받는 주소</p>
          <span className="block break-all font-mono text-2xl font-extrabold tracking-wide text-primary">
            {phase.targetEmail}
          </span>
          <p className="text-sm text-foreground">로 위 인증코드를 발송하세요.</p>
        </div>
        {phase.lastError && <p className="text-xs text-destructive">{phase.lastError}</p>}
      </div>
    );
  }
  if (phase.kind === "danal_waiting") {
    return (
      <div className="space-y-3 rounded-lg border border-primary/30 bg-primary/5 p-4">
        <div className="flex items-center gap-2 text-sm font-medium text-primary">
          <Loader2 className="h-4 w-4 animate-spin" /> 새 창에서 PASS 본인인증을 완료해주세요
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
      </div>
    );
  }
  if (phase.kind === "verified_profile") {
    return (
      <div className="space-y-3 rounded-lg border border-emerald-500/30 bg-emerald-500/5 p-4">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2 text-sm font-semibold text-emerald-600">
            <CheckCircle2 className="h-5 w-5" /> 인증 완료
          </div>
          {phase.memberType && (
            <span
              className={`rounded-full px-2.5 py-0.5 text-xs font-semibold ${
                phase.memberType === "인증회원"
                  ? "bg-emerald-100 text-emerald-700"
                  : "bg-muted text-muted-foreground"
              }`}
            >
              {phase.memberType}
            </span>
          )}
        </div>
        <dl className="space-y-1 text-sm">
          <div className="flex gap-2">
            <dt className="w-20 text-muted-foreground">이름</dt>
            <dd className="font-medium">{phase.nameSkipped ? "확인 안 됨" : phase.name || "-"}</dd>
          </div>
          <div className="flex gap-2">
            <dt className="w-20 text-muted-foreground">생년월일</dt>
            <dd className="font-medium">{phase.birthdate || "-"}</dd>
          </div>
          <div className="flex gap-2">
            <dt className="w-20 text-muted-foreground">성별</dt>
            <dd className="font-medium">{formatGender(phase.gender) ?? "-"}</dd>
          </div>
          {phase.ci && (
            <div className="flex gap-2">
              <dt className="w-20 text-muted-foreground shrink-0">CI</dt>
              <dd className="font-mono text-xs break-all text-muted-foreground">{phase.ci}</dd>
            </div>
          )}
        </dl>
        <Button variant="outline" size="sm" onClick={onReset}>처음으로</Button>
      </div>
    );
  }
  if (phase.kind === "verified_simple") {
    return (
      <div className="space-y-3 rounded-lg border border-emerald-500/30 bg-emerald-500/5 p-4">
        <div className="flex items-center gap-2 text-sm font-semibold text-emerald-600">
          <CheckCircle2 className="h-5 w-5" /> 인증 완료
        </div>
        <p className="text-sm">{phase.label}</p>
        <Button variant="outline" size="sm" onClick={onReset}>처음으로</Button>
      </div>
    );
  }
  if (phase.kind === "verified_danal") {
    return (
      <div className="space-y-3 rounded-lg border border-emerald-500/30 bg-emerald-500/5 p-4">
        <div className="flex items-center gap-2 text-sm font-semibold text-emerald-600">
          <CheckCircle2 className="h-5 w-5" /> 인증 완료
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
        </dl>
        <Button variant="outline" size="sm" onClick={onReset}>처음으로</Button>
      </div>
    );
  }

  // 오류·불일치·취소·만료 (공통 실패 카드)
  const failMap: Record<string, string> = {
    mismatch: "입력한 정보가 인증 결과와 일치하지 않습니다.",
    cancelled: "사용자가 인증을 취소했습니다.",
    expired: "인증 시간이 만료되었습니다.",
  };
  const msg = phase.kind === "error" ? phase.message : failMap[phase.kind] ?? "인증에 실패했습니다.";
  return (
    <div className="space-y-3 rounded-lg border border-destructive/30 bg-destructive/5 p-4">
      <div className="flex items-center gap-2 text-sm font-semibold text-destructive">
        <XCircle className="h-5 w-5" /> 인증 실패
      </div>
      <p className="text-sm text-foreground">{msg}</p>
      <Button variant="outline" size="sm" onClick={onReset}>다시 시도</Button>
    </div>
  );
}
