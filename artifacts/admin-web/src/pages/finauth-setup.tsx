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
  const [requestMsg, setRequestMsg] = useState<string | null>(null);
  const [requestError, setRequestError] = useState<string | null>(null);

  const [otp, setOtp] = useState("");
  const [confirmLoading, setConfirmLoading] = useState(false);
  const [confirmMsg, setConfirmMsg] = useState<string | null>(null);
  const [confirmError, setConfirmError] = useState<string | null>(null);

  const [showVnc, setShowVnc] = useState(false);
  const iframeRef = useRef<HTMLIFrameElement>(null);

  const loadStatus = useCallback(async () => {
    try {
      const s = await api.finauth.status();
      setStatus(s);
    } catch { /* ignore */ }
    finally { setStatusLoading(false); }
  }, []);

  useEffect(() => { void loadStatus(); }, [loadStatus]);

  useEffect(() => {
    if (!status?.sessionActive && !requestLoading && !confirmLoading) return;
    const id = setInterval(() => void loadStatus(), 4_000);
    return () => clearInterval(id);
  }, [status?.sessionActive, requestLoading, confirmLoading, loadStatus]);

  const handleRequest = async (force = false) => {
    setRequestLoading(true);
    setRequestMsg(null);
    setRequestError(null);
    setConfirmMsg(null);
    setConfirmError(null);
    setShowVnc(true);
    try {
      const res = await api.finauth.request({ force });
      if (res.status === "already_setup") {
        setRequestMsg("이미 금융인증서가 등록되어 있습니다.");
        setShowVnc(false);
      } else {
        setRequestMsg(`SMS OTP가 ${res.phone ?? "설정된 번호"}로 발송됐습니다. 아래에서 OTP를 입력하세요.`);
      }
      await loadStatus();
    } catch (e: unknown) {
      setRequestError(e instanceof Error ? e.message : "OTP 요청 실패");
      setShowVnc(false);
    } finally {
      setRequestLoading(false);
    }
  };

  const handleConfirm = async () => {
    if (!/^\d{6}$/.test(otp)) {
      setConfirmError("6자리 숫자를 입력하세요.");
      return;
    }
    setConfirmLoading(true);
    setConfirmMsg(null);
    setConfirmError(null);
    setShowVnc(true);
    try {
      const res = await api.finauth.confirm(otp);
      setConfirmMsg(res.message ?? "금융인증서 등록 완료!");
      setOtp("");
      setShowVnc(false);
      await loadStatus();
    } catch (e: unknown) {
      setConfirmError(e instanceof Error ? e.message : "OTP 확인 실패");
      setShowVnc(false);
    } finally {
      setConfirmLoading(false);
    }
  };

  const isRunning = requestLoading || confirmLoading;

  return (
    <AdminLayout>
      <div className="p-8 max-w-3xl mx-auto space-y-5">
        <div>
          <h1 className="text-2xl font-bold text-foreground">금융인증서 설정</h1>
          <p className="text-sm text-muted-foreground mt-1">
            주민등록증 진위확인에 사용하는 금융인증서(YESKEY) 등록 — 최초 1회 또는 재등록
          </p>
        </div>

        {/* 현재 상태 카드 */}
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
                    OTP 대기 중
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

        {/* 실시간 브라우저 화면 (VNC) */}
        {(showVnc || isRunning || status?.sessionActive) && (
          <div className="rounded-xl border bg-card overflow-hidden">
            <div className="flex items-center justify-between px-4 py-3 border-b bg-muted/40">
              <div className="flex items-center gap-2 text-sm font-medium">
                <Monitor className="h-4 w-4" />
                실시간 브라우저 화면
                {isRunning && (
                  <span className="inline-flex items-center gap-1 text-xs text-muted-foreground">
                    <Loader2 className="h-3 w-3 animate-spin" />
                    자동화 실행 중...
                  </span>
                )}
              </div>
              <button
                onClick={() => setShowVnc(false)}
                className="text-xs text-muted-foreground hover:text-foreground transition-colors"
              >
                닫기
              </button>
            </div>
            <iframe
              ref={iframeRef}
              src="/api/vnc"
              className="w-full"
              style={{ height: "480px", border: "none" }}
              title="VNC 실시간 뷰어"
            />
          </div>
        )}

        {/* VNC 보기 버튼 (실행 중이 아닐 때) */}
        {!showVnc && !isRunning && !status?.sessionActive && (
          <button
            onClick={() => setShowVnc(true)}
            className="inline-flex items-center gap-2 text-sm text-muted-foreground hover:text-foreground transition-colors"
          >
            <Monitor className="h-4 w-4" />
            브라우저 화면 보기
          </button>
        )}

        {/* OTP 요청 / 재등록 */}
        <div className="rounded-xl border bg-card p-5 space-y-4">
          <h2 className="text-base font-semibold">1단계 — OTP 요청</h2>
          <p className="text-sm text-muted-foreground">
            gov.kr에서 금융인증서 등록 화면을 열어 이름·전화번호·생년월일을 자동 입력하고
            SMS OTP를 발송합니다. <strong>30~60초</strong> 소요됩니다.
          </p>

          {requestMsg && (
            <div className="flex items-start gap-2 rounded-lg bg-green-50 border border-green-200 p-3 text-sm text-green-800">
              <CheckCircle2 className="h-4 w-4 mt-0.5 shrink-0" />
              {requestMsg}
            </div>
          )}
          {requestError && (
            <div className="flex items-start gap-2 rounded-lg bg-destructive/10 border border-destructive/20 p-3 text-sm text-destructive">
              <AlertCircle className="h-4 w-4 mt-0.5 shrink-0" />
              {requestError}
            </div>
          )}

          <div className="flex items-center gap-3 flex-wrap">
            {/* 미등록 상태: OTP 요청 버튼 */}
            {!status?.isSetup && !status?.sessionActive && (
              <button
                onClick={() => void handleRequest(false)}
                disabled={requestLoading}
                className="inline-flex items-center gap-2 rounded-lg bg-primary px-4 py-2 text-sm font-medium text-primary-foreground hover:bg-primary/90 transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
              >
                {requestLoading ? (
                  <><Loader2 className="h-4 w-4 animate-spin" />자동화 실행 중... (30~60초)</>
                ) : (
                  <><MessageSquare className="h-4 w-4" />OTP 문자 요청</>
                )}
              </button>
            )}

            {/* 등록됨 상태: 재등록 버튼 */}
            {status?.isSetup && (
              <button
                onClick={() => void handleRequest(true)}
                disabled={requestLoading}
                className="inline-flex items-center gap-2 rounded-lg border border-destructive/40 bg-destructive/5 px-4 py-2 text-sm font-medium text-destructive hover:bg-destructive/15 transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
              >
                {requestLoading ? (
                  <><Loader2 className="h-4 w-4 animate-spin" />재등록 진행 중... (30~60초)</>
                ) : (
                  <><RotateCcw className="h-4 w-4" />재등록</>
                )}
              </button>
            )}

            {/* 세션 활성 중: 대기 안내 */}
            {status?.sessionActive && !requestLoading && (
              <span className="text-sm text-muted-foreground">
                OTP 대기 중 — 아래에서 인증번호를 입력하세요
              </span>
            )}
          </div>
        </div>

        {/* OTP 입력 */}
        {(status?.sessionActive || confirmMsg) && (
          <div className="rounded-xl border bg-card p-5 space-y-4">
            <h2 className="text-base font-semibold">2단계 — OTP 입력</h2>
            <p className="text-sm text-muted-foreground">
              {status?.phone ?? "설정된 번호"}로 수신한 6자리 인증번호를 입력하세요.
              SMS 수신기(Android)가 연결된 경우 자동 처리됩니다.
            </p>

            {confirmMsg && (
              <div className="flex items-start gap-2 rounded-lg bg-green-50 border border-green-200 p-3 text-sm text-green-800">
                <CheckCircle2 className="h-4 w-4 mt-0.5 shrink-0" />
                {confirmMsg}
              </div>
            )}
            {confirmError && (
              <div className="flex items-start gap-2 rounded-lg bg-destructive/10 border border-destructive/20 p-3 text-sm text-destructive">
                <AlertCircle className="h-4 w-4 mt-0.5 shrink-0" />
                {confirmError}
              </div>
            )}

            <div className="flex items-center gap-3">
              <input
                type="text"
                inputMode="numeric"
                maxLength={6}
                value={otp}
                onChange={(e) => setOtp(e.target.value.replace(/\D/g, "").slice(0, 6))}
                onKeyDown={(e) => { if (e.key === "Enter") void handleConfirm(); }}
                placeholder="123456"
                className="w-32 rounded-lg border bg-background px-3 py-2 text-center text-lg font-mono tracking-widest focus:outline-none focus:ring-2 focus:ring-primary"
                autoFocus
              />
              <button
                onClick={() => void handleConfirm()}
                disabled={confirmLoading || otp.length !== 6}
                className="inline-flex items-center gap-2 rounded-lg bg-primary px-4 py-2 text-sm font-medium text-primary-foreground hover:bg-primary/90 transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
              >
                {confirmLoading ? (
                  <><Loader2 className="h-4 w-4 animate-spin" />PIN 입력 중...</>
                ) : (
                  <><KeyRound className="h-4 w-4" />확인</>
                )}
              </button>
            </div>
          </div>
        )}

        {/* 등록 완료 */}
        {status?.isSetup && !requestLoading && (
          <div className="rounded-xl border border-green-200 bg-green-50 p-5 space-y-2">
            <div className="flex items-center gap-2">
              <CheckCircle2 className="h-5 w-5 text-green-700" />
              <h2 className="text-base font-semibold text-green-900">금융인증서 등록 완료</h2>
            </div>
            <p className="text-sm text-green-800">
              이제 주민등록증 진위확인 API가 PIN 자동입력으로 동작합니다.
              재등록이 필요하면 위의 <strong>재등록</strong> 버튼을 누르세요.
            </p>
          </div>
        )}
      </div>
    </AdminLayout>
  );
}
