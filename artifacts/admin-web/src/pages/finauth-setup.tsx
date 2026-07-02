import { AdminLayout } from "@/components/layout";
import { useState, useEffect, useCallback } from "react";
import { api, type FinauthStatus } from "@/lib/api";
import {
  CheckCircle2,
  AlertCircle,
  RefreshCw,
  Loader2,
  KeyRound,
  MessageSquare,
  User,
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
  const [statusError, setStatusError] = useState<string | null>(null);

  const [requestLoading, setRequestLoading] = useState(false);
  const [requestMsg, setRequestMsg] = useState<string | null>(null);
  const [requestError, setRequestError] = useState<string | null>(null);

  const [otp, setOtp] = useState("");
  const [confirmLoading, setConfirmLoading] = useState(false);
  const [confirmMsg, setConfirmMsg] = useState<string | null>(null);
  const [confirmError, setConfirmError] = useState<string | null>(null);

  const loadStatus = useCallback(async () => {
    try {
      const s = await api.finauth.status();
      setStatus(s);
      setStatusError(null);
    } catch (e: unknown) {
      setStatusError(e instanceof Error ? e.message : "상태 조회 실패");
    } finally {
      setStatusLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadStatus();
  }, [loadStatus]);

  useEffect(() => {
    if (!status?.sessionActive) return;
    const id = setInterval(() => void loadStatus(), 5_000);
    return () => clearInterval(id);
  }, [status?.sessionActive, loadStatus]);

  const handleRequest = async () => {
    setRequestLoading(true);
    setRequestMsg(null);
    setRequestError(null);
    try {
      const res = await api.finauth.request();
      if (res.status === "already_setup") {
        setRequestMsg("이미 금융인증서가 등록되어 있습니다.");
      } else {
        setRequestMsg(`SMS OTP가 ${res.phone ?? "설정된 번호"}로 발송됐습니다. 아래에서 OTP를 입력하세요.`);
      }
      await loadStatus();
    } catch (e: unknown) {
      setRequestError(e instanceof Error ? e.message : "OTP 요청 실패");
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
    try {
      const res = await api.finauth.confirm(otp);
      setConfirmMsg(res.message ?? "금융인증서 등록 완료!");
      setOtp("");
      await loadStatus();
    } catch (e: unknown) {
      setConfirmError(e instanceof Error ? e.message : "OTP 확인 실패");
    } finally {
      setConfirmLoading(false);
    }
  };

  return (
    <AdminLayout>
      <div className="p-8 max-w-2xl mx-auto space-y-6">
        <div>
          <h1 className="text-2xl font-bold text-foreground">금융인증서 설정</h1>
          <p className="text-sm text-muted-foreground mt-1">
            주민등록증 진위확인에 사용하는 금융인증서(YESKEY) 최초 등록
          </p>
        </div>

        {/* 현재 상태 카드 */}
        <div className="rounded-xl border bg-card p-6 space-y-4">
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

          {statusError && (
            <p className="text-sm text-destructive">{statusError}</p>
          )}

          {status && (
            <div className="space-y-3">
              <div className="flex items-center gap-3">
                <StatusBadge isSetup={status.isSetup} />
                {status.sessionActive && (
                  <span className="inline-flex items-center gap-1.5 rounded-full bg-blue-100 px-3 py-1 text-sm font-medium text-blue-800">
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    OTP 대기 중
                  </span>
                )}
              </div>

              <div className="grid grid-cols-1 gap-2 text-sm">
                <div className="flex items-center gap-2 text-muted-foreground">
                  <User className="h-4 w-4 shrink-0" />
                  <span className="font-medium">이름:</span>
                  <span>{status.name ?? "미설정 (FINAUTH_NAME)"}</span>
                </div>
                <div className="flex items-center gap-2 text-muted-foreground">
                  <MessageSquare className="h-4 w-4 shrink-0" />
                  <span className="font-medium">전화번호:</span>
                  <span>{status.phone ?? "미설정 (FINAUTH_PHONE)"}</span>
                </div>
                <div className="flex items-center gap-2 text-muted-foreground">
                  <KeyRound className="h-4 w-4 shrink-0" />
                  <span className="font-medium">생년월일:</span>
                  <span>{status.birthdate ?? "미설정 (FINAUTH_BIRTHDATE)"}</span>
                </div>
              </div>
            </div>
          )}
        </div>

        {/* OTP 요청 */}
        {!status?.isSetup && (
          <div className="rounded-xl border bg-card p-6 space-y-4">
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

            <button
              onClick={() => void handleRequest()}
              disabled={requestLoading || !!status?.sessionActive}
              className="inline-flex items-center gap-2 rounded-lg bg-primary px-4 py-2 text-sm font-medium text-primary-foreground hover:bg-primary/90 transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
            >
              {requestLoading ? (
                <>
                  <Loader2 className="h-4 w-4 animate-spin" />
                  브라우저 자동화 중... (30~60초)
                </>
              ) : (
                <>
                  <MessageSquare className="h-4 w-4" />
                  OTP 문자 요청
                </>
              )}
            </button>
          </div>
        )}

        {/* OTP 입력 */}
        {(status?.sessionActive || confirmMsg) && !status?.isSetup && (
          <div className="rounded-xl border bg-card p-6 space-y-4">
            <h2 className="text-base font-semibold">2단계 — OTP 입력</h2>
            <p className="text-sm text-muted-foreground">
              {status?.phone ?? "설정된 번호"}로 수신한 6자리 인증번호를 입력하세요.
              SMS 수신기가 연결된 경우 자동 처리될 수 있습니다.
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
                placeholder="123456"
                className="w-32 rounded-lg border bg-background px-3 py-2 text-center text-lg font-mono tracking-widest focus:outline-none focus:ring-2 focus:ring-primary"
              />
              <button
                onClick={() => void handleConfirm()}
                disabled={confirmLoading || otp.length !== 6}
                className="inline-flex items-center gap-2 rounded-lg bg-primary px-4 py-2 text-sm font-medium text-primary-foreground hover:bg-primary/90 transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
              >
                {confirmLoading ? (
                  <>
                    <Loader2 className="h-4 w-4 animate-spin" />
                    PIN 입력 중...
                  </>
                ) : (
                  <>
                    <KeyRound className="h-4 w-4" />
                    확인
                  </>
                )}
              </button>
            </div>
          </div>
        )}

        {/* 등록 완료 안내 */}
        {status?.isSetup && (
          <div className="rounded-xl border border-green-200 bg-green-50 p-6 space-y-2">
            <div className="flex items-center gap-2">
              <CheckCircle2 className="h-5 w-5 text-green-700" />
              <h2 className="text-base font-semibold text-green-900">금융인증서 등록 완료</h2>
            </div>
            <p className="text-sm text-green-800">
              이제 주민등록증 진위확인 API가 PIN 자동입력으로 동작합니다.
              재등록이 필요하면 서버의 <code className="font-mono text-xs bg-green-100 px-1 rounded">/home/runner/govkr-finauth</code> 디렉터리를 삭제하고 다시 시작하세요.
            </p>
          </div>
        )}
      </div>
    </AdminLayout>
  );
}
