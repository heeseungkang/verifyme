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
  FileKey2,
  CreditCard,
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

  const [methodLoading, setMethodLoading] = useState(false);
  const [methodError, setMethodError] = useState<string | null>(null);

  const [vncExpanded, setVncExpanded] = useState(false);

  const [completeManualLoading, setCompleteManualLoading] = useState(false);
  const [completeManualError, setCompleteManualError]     = useState<string | null>(null);
  const [completeManualDone, setCompleteManualDone]       = useState(false);

  const [ocrCode, setOcrCode]         = useState<string | null>(null);
  const [ocrReason, setOcrReason]     = useState<string | null>(null);
  const [ocrLoading, setOcrLoading]   = useState(false);
  const [ocrImage, setOcrImage]       = useState<string | null>(null);
  const [ocrTs, setOcrTs]             = useState<string | null>(null);
  const ocrPollRef = useRef<ReturnType<typeof setInterval> | null>(null);

  const iframeRef = useRef<HTMLIFrameElement>(null);

  const loadStatus = useCallback(async (): Promise<FinauthStatus | undefined> => {
    try {
      const s = await api.finauth.status();
      setStatus(s);
      return s;
    } catch { return undefined; }
    finally { setStatusLoading(false); }
  }, []);

  useEffect(() => { void loadStatus(); }, [loadStatus]);

  useEffect(() => {
    if (!status?.sessionActive && !requestLoading) return;
    const id = setInterval(() => void loadStatus(), 4_000);
    return () => clearInterval(id);
  }, [status?.sessionActive, requestLoading, loadStatus]);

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
    void runOcr(true);
    ocrPollRef.current = setInterval(() => void runOcr(true), 10_000);
    return () => {
      if (ocrPollRef.current) { clearInterval(ocrPollRef.current); ocrPollRef.current = null; }
    };
  }, [status?.sessionActive, runOcr]);

  const handleCompleteManual = async () => {
    setCompleteManualLoading(true);
    setCompleteManualError(null);
    setCompleteManualDone(false);
    try {
      await api.finauth.completeManual();
      setCompleteManualDone(true);
      await loadStatus();
    } catch (e: unknown) {
      setCompleteManualError(e instanceof Error ? e.message : "완료 처리 실패");
    } finally {
      setCompleteManualLoading(false);
    }
  };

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

  const handleSetMethod = async (method: "shared-cert" | "financial-cert" | "auto") => {
    setMethodLoading(true);
    setMethodError(null);
    try {
      await api.finauth.setMethod(method);
      await loadStatus();
    } catch (e: unknown) {
      setMethodError(e instanceof Error ? e.message : "방식 전환 실패");
    } finally {
      setMethodLoading(false);
    }
  };

  const showVnc = requestLoading || !!status?.sessionActive || vncExpanded;
  const effectiveMethod = status?.method ?? "financial-cert";
  const sharedCertAvailable = status?.sharedCertAvailable ?? false;
  const currentPref = status?.methodPref ?? "auto";

  return (
    <AdminLayout>
      <div className="p-8 max-w-3xl mx-auto space-y-5">
        <div>
          <h1 className="text-2xl font-bold text-foreground">인증서 설정</h1>
          <p className="text-sm text-muted-foreground mt-1">
            주민등록증 진위확인에 사용할 인증서 방식을 선택하고 관리합니다
          </p>
        </div>

        {/* ── 방식 선택 ── */}
        <div className="rounded-xl border bg-card p-5 space-y-4">
          <div className="flex items-center justify-between">
            <h2 className="text-base font-semibold">인증 방식 선택</h2>
            {methodLoading && <Loader2 className="h-4 w-4 animate-spin text-muted-foreground" />}
          </div>

          {methodError && (
            <div className="flex items-start gap-2 rounded-lg bg-destructive/10 border border-destructive/20 p-3 text-sm text-destructive">
              <AlertCircle className="h-4 w-4 mt-0.5 shrink-0" />
              {methodError}
            </div>
          )}

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            {/* 공동인증서 */}
            <button
              onClick={() => void handleSetMethod("shared-cert")}
              disabled={methodLoading || !sharedCertAvailable}
              className={`relative flex flex-col items-start gap-2 rounded-xl border-2 p-4 text-left transition-all disabled:opacity-50 disabled:cursor-not-allowed ${
                effectiveMethod === "shared-cert"
                  ? "border-primary bg-primary/5"
                  : "border-border hover:border-primary/40 hover:bg-muted/40"
              }`}
            >
              <div className="flex items-center gap-2 w-full">
                <FileKey2 className="h-5 w-5 text-primary shrink-0" />
                <span className="font-semibold text-sm">공동인증서</span>
                {effectiveMethod === "shared-cert" && (
                  <span className="ml-auto inline-flex items-center gap-1 rounded-full bg-primary/15 px-2 py-0.5 text-xs font-medium text-primary">
                    <CheckCircle2 className="h-3 w-3" />사용 중
                  </span>
                )}
              </div>
              <p className="text-xs text-muted-foreground">
                .p12 파일 + 비밀번호로 매 요청마다 즉시 인증.
                setup 단계 없이 빠르게 동작합니다.
              </p>
              <div className={`text-xs font-medium mt-1 ${sharedCertAvailable ? "text-green-700" : "text-amber-700"}`}>
                {sharedCertAvailable
                  ? "✓ CERT_P12_B64 + CERT_PASS 설정됨"
                  : "✗ CERT_P12_B64 / CERT_PASS 미설정"}
              </div>
            </button>

            {/* 금융인증서 */}
            <button
              onClick={() => void handleSetMethod("financial-cert")}
              disabled={methodLoading}
              className={`relative flex flex-col items-start gap-2 rounded-xl border-2 p-4 text-left transition-all disabled:opacity-50 disabled:cursor-not-allowed ${
                effectiveMethod === "financial-cert"
                  ? "border-primary bg-primary/5"
                  : "border-border hover:border-primary/40 hover:bg-muted/40"
              }`}
            >
              <div className="flex items-center gap-2 w-full">
                <CreditCard className="h-5 w-5 text-primary shrink-0" />
                <span className="font-semibold text-sm">금융인증서 (YESKEY)</span>
                {effectiveMethod === "financial-cert" && (
                  <span className="ml-auto inline-flex items-center gap-1 rounded-full bg-primary/15 px-2 py-0.5 text-xs font-medium text-primary">
                    <CheckCircle2 className="h-3 w-3" />사용 중
                  </span>
                )}
              </div>
              <p className="text-xs text-muted-foreground">
                최초 1회 SMS OTP + PIN 등록 후 저장 프로필로 PIN만 입력.
                느리지만 공동인증서 없이 사용 가능합니다.
              </p>
              <div className={`text-xs font-medium mt-1 ${status?.isSetup ? "text-green-700" : "text-amber-700"}`}>
                {status?.isSetup ? "✓ 프로필 등록됨" : "✗ 프로필 미등록 (아래에서 등록)"}
              </div>
            </button>
          </div>

          {currentPref === "auto" && (
            <p className="text-xs text-muted-foreground border-l-2 border-border pl-3">
              현재 자동 선택 모드입니다. CERT_P12_B64 환경변수 설정 여부에 따라 방식이 자동으로 결정됩니다.
            </p>
          )}
        </div>

        {/* ── 공동인증서 상태 ── */}
        {effectiveMethod === "shared-cert" && (
          <div className={`rounded-xl border p-5 space-y-3 ${sharedCertAvailable ? "border-green-200 bg-green-50" : "border-amber-200 bg-amber-50"}`}>
            <div className="flex items-center gap-2">
              <FileKey2 className={`h-5 w-5 ${sharedCertAvailable ? "text-green-700" : "text-amber-700"}`} />
              <h2 className={`text-base font-semibold ${sharedCertAvailable ? "text-green-900" : "text-amber-900"}`}>
                공동인증서 상태
              </h2>
            </div>
            {sharedCertAvailable ? (
              <div className="space-y-1.5 text-sm text-green-800">
                <p className="flex items-center gap-2"><CheckCircle2 className="h-4 w-4" /> CERT_P12_B64 환경변수 설정됨</p>
                <p className="flex items-center gap-2"><CheckCircle2 className="h-4 w-4" /> CERT_PASS 환경변수 설정됨</p>
                <p className="text-xs text-green-700 mt-2">
                  진위확인 요청 시 자동으로 .p12 파일을 사용합니다. 별도 setup 단계가 필요 없습니다.
                </p>
              </div>
            ) : (
              <div className="space-y-1.5 text-sm text-amber-800">
                <p>CERT_P12_B64 또는 CERT_PASS 환경변수가 설정되지 않았습니다.</p>
                <p className="text-xs">
                  Replit Secrets에서 <code className="bg-amber-100 px-1 rounded">CERT_P12_B64</code> (base64 인코딩된 .p12)과{" "}
                  <code className="bg-amber-100 px-1 rounded">CERT_PASS</code> (인증서 비밀번호)를 설정하세요.
                </p>
              </div>
            )}
          </div>
        )}

        {/* ── 금융인증서 설정 섹션 ── */}
        {effectiveMethod === "financial-cert" && (
          <>
            {/* 현재 상태 */}
            <div className="rounded-xl border bg-card p-5 space-y-4">
              <div className="flex items-center justify-between">
                <h2 className="text-base font-semibold">금융인증서 등록 상태</h2>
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

            {/* VNC 안내 */}
            {status?.sessionActive && (
              <div className="rounded-xl border-2 border-blue-200 bg-blue-50 p-5 space-y-2">
                <div className="flex items-center gap-2 text-blue-800">
                  <Monitor className="h-5 w-5" />
                  <h2 className="text-base font-semibold">VNC 화면에서 인증번호 확인</h2>
                </div>
                <p className="text-sm text-blue-700">
                  아래 실시간 브라우저 화면에 표시된 인증번호를 확인하시고, 수신된 SMS에 해당 번호를 <strong>회신</strong>하세요.
                </p>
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
              {completeManualError && (
                <div className="flex items-start gap-2 rounded-lg bg-destructive/10 border border-destructive/20 p-3 text-sm text-destructive">
                  <AlertCircle className="h-4 w-4 mt-0.5 shrink-0" />
                  수동 완료 오류: {completeManualError}
                </div>
              )}
              {completeManualDone && (
                <div className="flex items-center gap-2 rounded-lg bg-green-50 border border-green-200 p-3 text-sm text-green-800">
                  <CheckCircle2 className="h-4 w-4 shrink-0" />
                  금융인증서 등록 완료 처리됐습니다.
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
                  <button
                    onClick={() => void handleCompleteManual()}
                    disabled={completeManualLoading}
                    className="inline-flex items-center gap-2 rounded-lg bg-green-600 px-4 py-2 text-sm font-medium text-white hover:bg-green-700 transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
                  >
                    {completeManualLoading
                      ? <><Loader2 className="h-4 w-4 animate-spin" />완료 처리 중…</>
                      : <><CheckCircle2 className="h-4 w-4" />VNC에서 직접 완료했어요</>}
                  </button>
                )}
              </div>
            </div>

            {/* VNC 뷰어 */}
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
                      onClick={() => void runOcr(false)}
                      disabled={ocrLoading || !status?.sessionActive}
                      className="inline-flex items-center gap-1.5 text-xs text-muted-foreground hover:text-foreground transition-colors disabled:opacity-40"
                      title="화면에서 인증번호 OCR"
                    >
                      <ScanLine className="h-3.5 w-3.5" />
                      {ocrLoading ? "읽는 중…" : "인증번호 읽기"}
                    </button>
                    <button
                      onClick={() => setVncExpanded((v) => !v)}
                      className="text-muted-foreground hover:text-foreground transition-colors"
                    >
                      {vncExpanded ? <Minimize2 className="h-4 w-4" /> : <Maximize2 className="h-4 w-4" />}
                    </button>
                  </div>
                </div>

                {/* OCR 결과 */}
                {(ocrCode || ocrReason) && (
                  <div className={`px-4 py-2 border-b text-sm flex items-center gap-3 ${ocrCode ? "bg-green-50 border-green-200" : "bg-amber-50 border-amber-200"}`}>
                    {ocrCode ? (
                      <>
                        <CheckCircle2 className="h-4 w-4 text-green-700 shrink-0" />
                        <span className="text-green-800">인증번호: <span className="font-mono font-bold text-base">{ocrCode}</span></span>
                        {ocrTs && <span className="text-xs text-green-600 ml-auto">{ocrTs}</span>}
                        {ocrImage && (
                          <img src={`data:image/png;base64,${ocrImage}`} alt="스크린샷" className="h-12 rounded shadow-sm border border-green-200" />
                        )}
                      </>
                    ) : (
                      <>
                        <AlertCircle className="h-4 w-4 text-amber-700 shrink-0" />
                        <span className="text-amber-800 text-xs">{ocrReason}</span>
                        {ocrTs && <span className="text-xs text-amber-600 ml-auto">{ocrTs}</span>}
                      </>
                    )}
                  </div>
                )}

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
          </>
        )}
      </div>
    </AdminLayout>
  );
}
