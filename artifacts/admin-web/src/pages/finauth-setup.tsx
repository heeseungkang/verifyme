import { AdminLayout } from "@/components/layout";
import { useState, useEffect, useCallback, useRef } from "react";
import { api, type FinauthStatus } from "@/lib/api";
import {
  CheckCircle2,
  AlertCircle,
  RefreshCw,
  Loader2,
  KeyRound,
  MessageSquare,
  User,
  Monitor,
  RotateCcw,
  Maximize2,
  Minimize2,
  ScanLine,
} from "lucide-react";

function StatusBadge({ isSetup }: { isSetup: boolean }) {
  if (isSetup) {
    return (
      <span className="inline-flex items-center gap-1.5 rounded-full bg-green-100 px-3 py-1 text-sm font-medium text-green-800">
        <CheckCircle2 className="h-4 w-4" />
        등록됨
      </span>
    );
  }
  return (
    <span className="inline-flex items-center gap-1.5 rounded-full bg-yellow-100 px-3 py-1 text-sm font-medium text-yellow-800">
      <AlertCircle className="h-4 w-4" />
      미등록
    </span>
  );
}

export default function FinauthSetupPage() {
  const [status, setStatus] = useState<FinauthStatus | null>(null);
  const [statusLoading, setStatusLoading] = useState(true);

  const [requestLoading, setRequestLoading] = useState(false);
  const [requestError, setRequestError] = useState<string | null>(null);

  const [vncExpanded, setVncExpanded] = useState(false);

  // OCR 상태
  const [ocrCode, setOcrCode]         = useState<string | null>(null);
  const [ocrReason, setOcrReason]     = useState<string | null>(null);
  const [ocrLoading, setOcrLoading]   = useState(false);
  const [ocrImage, setOcrImage]       = useState<string | null>(null);
  const [ocrTs, setOcrTs]             = useState<string | null>(null);
  const ocrPollRef = useRef<ReturnType<typeof setInterval> | null>(null);

  const iframeRef = useRef<HTMLIFrameElement>(null);

  const loadStatus = useCallback(async () => {
    try {
      const s = await api.finauth.status();
      setStatus(s);
      return s;
    } catch { /* ignore */ }
    finally { setStatusLoading(false); }
  }, []);

  useEffect(() => { void loadStatus(); }, [loadStatus]);

  // 상태 폴링 (세션 활성 시)
  useEffect(() => {
    if (!status?.sessionActive && !requestLoading) return;
    const id = setInterval(() => void loadStatus(), 4_000);
    return () => clearInterval(id);
  }, [status?.sessionActive, requestLoading, loadStatus]);

  // OCR 폴링 — 세션 활성 중 10초마다 자동 실행
  const runOcr = useCallback(async (silent = false) => {
    if (!silent) setOcrLoading(true);
    try {
      const res = await api.finauth.screenOcr();
      if (res.code) {
        setOcrCode(res.code);
        setOcrReason(null);
        setOcrTs(new Date().toLocaleTimeString("ko-KR"));
        if (res.imageB64) setOcrImage(res.imageB64);
      } else {
        if (!silent) {
          setOcrCode(null);
          setOcrReason(res.reason ?? "화면에서 인증번호를 찾지 못했습니다");
          if (res.imageB64) setOcrImage(res.imageB64);
          setOcrTs(new Date().toLocaleTimeString("ko-KR"));
        }
      }
    } catch { /* ignore */ }
    finally { if (!silent) setOcrLoading(false); }
  }, []);

  useEffect(() => {
    if (!status?.sessionActive) {
      if (ocrPollRef.current) { clearInterval(ocrPollRef.current); ocrPollRef.current = null; }
      return;
    }
    // 세션 활성 시작 시 즉시 한 번 조회
    void runOcr(true);
    ocrPollRef.current = setInterval(() => void runOcr(true), 10_000);
    return () => {
      if (ocrPollRef.current) { clearInterval(ocrPollRef.current); ocrPollRef.current = null; }
    };
  }, [status?.sessionActive, runOcr]);

  const handleRequest = async (force = false) => {
    setRequestLoading(true);
    setRequestError(null);
    setOcrCode(null);
    setOcrReason(null);
    setOcrImage(null);
    try {
      await api.finauth.request({ force });
      await loadStatus();
    } catch (e: unknown) {
      setRequestError(e instanceof Error ? e.message : "요청 실패");
    } finally {
      setRequestLoading(false);
    }
  };

  const showVnc = requestLoading || !!status?.sessionActive || vncExpanded;

  return (
    <AdminLayout>
      <div className="p-8 max-w-3xl mx-auto space-y-5">
        <div>
          <h1 className="text-2xl font-bold text-foreground">금융인증서 설정</h1>
          <p className="text-sm text-muted-foreground mt-1">
            주민등록증 진위확인에 사용하는 금융인증서(YESKEY) 등록
          </p>
        </div>

        {/* 현재 상태 */}
        <div className="rounded-xl border bg-card p-5 space-y-4">
          <div className="flex items-center justify-between">
            <h2 className="text-base font-semibold">현재 상태</h2>
            <button
              onClick={() => void loadStatus()}
              className="text-muted-foreground hover:text-foreground transition-colors"
              title="새로고침"
            >
              <RefreshCw className={`h-4 w-4 ${statusLoading ? "animate-spin" : ""}`} />
            </button>
          </div>
          {status && (
            <div className="space-y-3">
              <div className="flex items-center gap-3 flex-wrap">
                <StatusBadge isSetup={status.isSetup} />
                {status.sessionActive && (
                  <span className="inline-flex items-center gap-1.5 rounded-full bg-blue-100 px-3 py-1 text-sm font-medium text-blue-800">
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    인증 진행 중
                  </span>
                )}
              </div>
              <div className="grid grid-cols-1 gap-1.5 text-sm">
                <div className="flex items-center gap-2 text-muted-foreground">
                  <User className="h-3.5 w-3.5 shrink-0" />
                  <span className="font-medium w-16">이름</span>
                  <span>{status.name ?? "미설정"}</span>
                </div>
                <div className="flex items-center gap-2 text-muted-foreground">
                  <MessageSquare className="h-3.5 w-3.5 shrink-0" />
                  <span className="font-medium w-16">전화번호</span>
                  <span>{status.phone ?? "미설정"}</span>
                </div>
                <div className="flex items-center gap-2 text-muted-foreground">
                  <KeyRound className="h-3.5 w-3.5 shrink-0" />
                  <span className="font-medium w-16">생년월일</span>
                  <span>{status.birthdate ?? "미설정"}</span>
                </div>
              </div>
            </div>
          )}
        </div>

        {/* ── OCR 인증번호 박스 ── 세션 활성 중이면 항상 상단에 표시 */}
        {status?.sessionActive && (
          <div className={`rounded-xl border-2 p-5 space-y-3 ${ocrCode ? "border-blue-400 bg-blue-50" : "border-dashed border-muted-foreground/30 bg-muted/30"}`}>
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <ScanLine className={`h-5 w-5 ${ocrCode ? "text-blue-600" : "text-muted-foreground"}`} />
                <h2 className={`text-base font-semibold ${ocrCode ? "text-blue-900" : ""}`}>
                  화면 인증번호 (OCR)
                </h2>
                {ocrTs && (
                  <span className="text-xs text-muted-foreground">{ocrTs} 기준</span>
                )}
              </div>
              <button
                onClick={() => void runOcr(false)}
                disabled={ocrLoading}
                className="inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-medium hover:bg-muted transition-colors disabled:opacity-50"
              >
                {ocrLoading
                  ? <><Loader2 className="h-3 w-3 animate-spin" />읽는 중…</>
                  : <><ScanLine className="h-3 w-3" />지금 읽기</>}
              </button>
            </div>

            {ocrCode ? (
              <div className="space-y-2">
                <p className="text-sm text-blue-800 font-medium">
                  아래 번호를 수신된 SMS에 <strong>회신</strong>하세요:
                </p>
                <div className="flex items-center gap-4">
                  <span className="text-5xl font-mono font-bold tracking-widest text-blue-700 select-all">
                    {ocrCode}
                  </span>
                  <button
                    onClick={() => navigator.clipboard.writeText(ocrCode)}
                    className="text-xs text-blue-600 hover:text-blue-800 underline underline-offset-2"
                  >
                    복사
                  </button>
                </div>
              </div>
            ) : (
              <div className="text-sm text-muted-foreground space-y-1">
                {ocrLoading
                  ? <p>화면을 분석 중입니다…</p>
                  : ocrReason
                    ? <p>{ocrReason}</p>
                    : <p>10초마다 자동으로 화면을 스캔합니다. "지금 읽기"를 눌러도 됩니다.</p>
                }
              </div>
            )}

            {/* OCR이 찍은 스크린샷 미리보기 */}
            {ocrImage && (
              <details className="text-xs text-muted-foreground">
                <summary className="cursor-pointer hover:text-foreground select-none">스크린샷 미리보기</summary>
                <img
                  src={`data:image/png;base64,${ocrImage}`}
                  alt="screen capture"
                  className="mt-2 rounded border max-w-full"
                  style={{ maxHeight: 320, objectFit: "contain" }}
                />
              </details>
            )}
          </div>
        )}

        {/* 등록 시작 버튼 */}
        <div className="rounded-xl border bg-card p-5 space-y-4">
          <h2 className="text-base font-semibold">등록 시작</h2>
          {requestError && (
            <div className="flex items-start gap-2 rounded-lg bg-destructive/10 border border-destructive/20 p-3 text-sm text-destructive">
              <AlertCircle className="h-4 w-4 mt-0.5 shrink-0" />
              {requestError}
            </div>
          )}
          <div className="flex items-center gap-3 flex-wrap">
            {!status?.isSetup && !status?.sessionActive && (
              <button
                onClick={() => void handleRequest(false)}
                disabled={requestLoading}
                className="inline-flex items-center gap-2 rounded-lg bg-primary px-4 py-2 text-sm font-medium text-primary-foreground hover:bg-primary/90 transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
              >
                {requestLoading
                  ? <><Loader2 className="h-4 w-4 animate-spin" />자동화 실행 중… (30~60초)</>
                  : <><MessageSquare className="h-4 w-4" />등록 시작</>}
              </button>
            )}
            {status?.isSetup && (
              <button
                onClick={() => void handleRequest(true)}
                disabled={requestLoading}
                className="inline-flex items-center gap-2 rounded-lg border border-destructive/40 bg-destructive/5 px-4 py-2 text-sm font-medium text-destructive hover:bg-destructive/15 transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
              >
                {requestLoading
                  ? <><Loader2 className="h-4 w-4 animate-spin" />재등록 진행 중…</>
                  : <><RotateCcw className="h-4 w-4" />재등록</>}
              </button>
            )}
            {status?.sessionActive && !requestLoading && (
              <span className="text-sm text-muted-foreground">위 OCR 박스에서 인증번호를 확인하세요</span>
            )}
          </div>
        </div>

        {/* 실시간 브라우저 화면 (VNC) */}
        {showVnc && (
          <div className="rounded-xl border bg-card overflow-hidden">
            <div className="flex items-center justify-between px-4 py-3 border-b bg-muted/40">
              <div className="flex items-center gap-2 text-sm font-medium">
                <Monitor className="h-4 w-4" />
                실시간 브라우저 화면
                {(requestLoading || status?.sessionActive) && (
                  <span className="inline-flex items-center gap-1 text-xs text-blue-600 font-medium">
                    <Loader2 className="h-3 w-3 animate-spin" />
                    자동화 실행 중
                  </span>
                )}
              </div>
              <div className="flex items-center gap-2">
                <button
                  onClick={() => setVncExpanded((v) => !v)}
                  className="text-muted-foreground hover:text-foreground transition-colors"
                  title={vncExpanded ? "축소" : "확대"}
                >
                  {vncExpanded ? <Minimize2 className="h-4 w-4" /> : <Maximize2 className="h-4 w-4" />}
                </button>
              </div>
            </div>
            <iframe
              ref={iframeRef}
              src="/api/vnc"
              className="w-full"
              style={{ height: vncExpanded ? "700px" : "520px", border: "none" }}
              title="VNC 실시간 뷰어"
            />
            {status?.sessionActive && (
              <div className="border-t bg-amber-50 px-4 py-3">
                <p className="text-sm text-amber-800">
                  📱 위 <strong>OCR 박스</strong>에서 인증번호를 자동으로 읽어 표시합니다. VNC에서도 직접 확인 가능합니다.
                </p>
              </div>
            )}
          </div>
        )}

        {!showVnc && (
          <button
            onClick={() => setVncExpanded(true)}
            className="inline-flex items-center gap-2 text-sm text-muted-foreground hover:text-foreground transition-colors"
          >
            <Monitor className="h-4 w-4" />
            브라우저 화면 보기
          </button>
        )}

        {/* 등록 완료 */}
        {status?.isSetup && !requestLoading && (
          <div className="rounded-xl border border-green-200 bg-green-50 p-5 space-y-2">
            <div className="flex items-center gap-2">
              <CheckCircle2 className="h-5 w-5 text-green-700" />
              <h2 className="text-base font-semibold text-green-900">금융인증서 등록 완료</h2>
            </div>
            <p className="text-sm text-green-800">
              주민등록증 진위확인 API가 PIN 자동입력으로 동작합니다.
              재등록이 필요하면 위의 <strong>재등록</strong> 버튼을 누르세요.
            </p>
          </div>
        )}
      </div>
    </AdminLayout>
  );
}
