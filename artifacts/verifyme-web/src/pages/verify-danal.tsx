/**
 * 다날 휴대폰 본인인증 호스티드 페이지.
 *
 * 고객사가 세션 생성(POST /v1/verify/danal/request) 후 발급받은 verification_url
 * (`/verify/danal/:sessionId`)로 최종 사용자를 이동시키면 이 페이지가 뜬다.
 *
 * 흐름:
 *   1. GET /v1/verify/danal/config/:sessionId 로 포트원 브라우저 SDK 초기화값을 받는다.
 *   2. PortOne.requestIdentityVerification()을 호출한다.
 *      - 데스크톱 팝업 방식: 프로미스가 resolve/reject 되면 바로 처리.
 *      - 모바일 리디렉션 방식: 이 페이지로 그대로 리디렉션되어 돌아오므로,
 *        쿼리스트링에 identityVerificationTxId가 있으면 "돌아온 시점"으로 간주한다.
 *   3. 두 경우 모두 POST /v1/verify/danal/complete/:sessionId 를 호출해 서버가
 *      직접 포트원에 재조회한 결과만 신뢰한다(이 페이지가 들고 있는 값은 신뢰하지 않음).
 *   4. redirect_url이 설정된 세션이면 서버 응답의 redirect_url로 최종 이동한다.
 */

import { useEffect, useRef, useState } from "react";
import { useParams } from "wouter";
import { CheckCircle2, Loader2, XCircle, ShieldCheck } from "lucide-react";
import { getBaseUrl } from "@/lib/api";

type Stage =
  | "loading"
  | "opening"
  | "verifying"
  | "success"
  | "expired"
  | "already_done"
  | "cancelled"
  | "failed"
  | "error";

interface DanalConfig {
  sessionId: string;
  storeId: string;
  channelKey: string;
  identityVerificationId: string;
  expiresAt: string;
}

interface DanalCompleteResult {
  status: "verified";
  verified: true;
  verified_at: string;
  redirect_url?: string;
}

async function apiFetch<T>(path: string, options?: RequestInit): Promise<T> {
  const res = await fetch(`${getBaseUrl()}${path}`, options);
  const data = (await res.json()) as T & { error?: string; status?: string };
  if (!res.ok) throw Object.assign(new Error(data.error ?? `HTTP ${res.status}`), { data });
  return data;
}

export default function VerifyDanal() {
  const params = useParams<{ sessionId: string }>();
  const sessionId = params.sessionId ?? "";
  const [stage, setStage] = useState<Stage>("loading");
  const [errorMsg, setErrorMsg] = useState("");
  const startedRef = useRef(false);

  useEffect(() => {
    if (!sessionId || startedRef.current) return;
    startedRef.current = true;

    void (async () => {
      let config: DanalConfig;
      try {
        config = await apiFetch<DanalConfig>(`/v1/verify/danal/config/${sessionId}`);
      } catch (err: unknown) {
        const data = (err as { data?: { status?: string } })?.data;
        if (data?.status === "verified") setStage("already_done");
        else if (data?.status === "expired") setStage("expired");
        else setStage("error");
        setErrorMsg(err instanceof Error ? err.message : "인증 세션을 확인할 수 없습니다.");
        return;
      }

      const returningFromRedirect = new URLSearchParams(window.location.search).has(
        "identityVerificationTxId",
      );

      if (returningFromRedirect) {
        await completeVerification();
        return;
      }

      setStage("opening");
      try {
        const { requestIdentityVerification } = await import("@portone/browser-sdk/v2");
        const redirectUrl = window.location.href.split("?")[0];
        const result = await requestIdentityVerification({
          storeId: config.storeId,
          channelKey: config.channelKey,
          identityVerificationId: config.identityVerificationId,
          redirectUrl,
        });

        // 리디렉션 방식이면 위 프로미스는 resolve되지 않고 페이지가 이동한다.
        // 여기 도달했다면 팝업/인앱 방식으로 완료(또는 취소/실패)된 것이다.
        if (!result || result.code) {
          if (result?.code === "FAILURE_TYPE_PG" || result?.code) {
            setStage("cancelled");
            setErrorMsg(result?.message ?? "본인인증이 취소되었습니다.");
            return;
          }
        }
        await completeVerification();
      } catch (err: unknown) {
        setStage("error");
        setErrorMsg(err instanceof Error ? err.message : "본인인증 창을 여는 중 오류가 발생했습니다.");
      }
    })();

    async function completeVerification(retriesLeft = 2) {
      setStage("verifying");
      try {
        const result = await apiFetch<DanalCompleteResult>(`/v1/verify/danal/complete/${sessionId}`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
        });
        setStage("success");
        if (result.redirect_url) {
          setTimeout(() => {
            window.location.href = result.redirect_url!;
          }, 1200);
        }
      } catch (err: unknown) {
        const data = (err as { data?: { code?: string } })?.data;
        // 포트원 쪽에서 아직 인증이 진행 중(READY)이면 실패로 확정하지 않고 잠시 후 재시도한다.
        if (data?.code === "VERIFICATION_PENDING" && retriesLeft > 0) {
          setTimeout(() => void completeVerification(retriesLeft - 1), 1500);
          return;
        }
        if (data?.code === "NOT_VERIFIED") setStage("failed");
        else setStage("error");
        setErrorMsg(err instanceof Error ? err.message : "본인인증 확인에 실패했습니다.");
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sessionId]);

  return (
    <div className="flex min-h-screen items-center justify-center bg-muted/30 p-4">
      <div className="w-full max-w-sm space-y-6 rounded-xl border border-border bg-card p-8 text-center shadow-sm">
        <div className="flex items-center justify-center gap-2 text-sm font-bold text-foreground">
          <ShieldCheck className="h-5 w-5 text-primary" /> 다날 휴대폰 본인인증
        </div>

        {(stage === "loading" || stage === "opening" || stage === "verifying") && (
          <div className="space-y-3">
            <Loader2 className="mx-auto h-10 w-10 animate-spin text-primary" />
            <p className="text-sm text-muted-foreground">
              {stage === "loading" && "인증 세션을 확인하고 있습니다…"}
              {stage === "opening" && "본인인증 창을 여는 중입니다…"}
              {stage === "verifying" && "인증 결과를 확인하고 있습니다…"}
            </p>
          </div>
        )}

        {stage === "success" && (
          <div className="space-y-3">
            <CheckCircle2 className="mx-auto h-10 w-10 text-emerald-500" />
            <p className="text-sm font-medium text-foreground">본인인증이 완료되었습니다</p>
            <p className="text-xs text-muted-foreground">이 창을 닫고 원래 화면으로 돌아가세요.</p>
          </div>
        )}

        {(stage === "expired" || stage === "already_done" || stage === "cancelled" || stage === "failed" || stage === "error") && (
          <div className="space-y-3">
            <XCircle className="mx-auto h-10 w-10 text-destructive" />
            <p className="text-sm font-medium text-foreground">
              {stage === "expired" && "인증 시간이 만료되었습니다."}
              {stage === "already_done" && "이미 인증이 완료된 세션입니다."}
              {stage === "cancelled" && "본인인증이 취소되었습니다."}
              {stage === "failed" && "본인인증에 실패했습니다."}
              {stage === "error" && "오류가 발생했습니다."}
            </p>
            {errorMsg && <p className="text-xs text-muted-foreground">{errorMsg}</p>}
          </div>
        )}
      </div>
    </div>
  );
}
