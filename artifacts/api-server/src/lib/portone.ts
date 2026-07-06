/**
 * 포트원(PortOne) V2 REST API 클라이언트 — 다날 휴대폰 본인인증.
 *
 * 원래 v1(아임포트) 연동으로 시작했으나, 사용자 요청으로 v2로 전환했다(2026-07-06).
 * v2는 토큰 캐싱이 필요 없고 `Authorization: PortOne {API_SECRET}` 헤더 하나로 인증한다.
 *
 * 위조 방지 설계:
 *   브라우저 SDK(@portone/browser-sdk)가 완료 콜백/redirect 쿼리스트링으로 돌려주는
 *   identityVerificationId는 클라이언트가 임의로 조작할 수 있으므로 절대 그대로 신뢰하지 않는다.
 *   대신 이 서버는 내부 세션 id(sessionId, UUID)로부터 identityVerificationId를 결정론적으로
 *   도출해서 사용하며(deriveIdentityVerificationId), 완료 처리 시에도 클라이언트가 보낸 값이
 *   아니라 이 서버가 다시 계산한 값으로만 GET /identity-verifications/{id}를 호출해
 *   포트원 서버에서 결과를 재조회한 뒤에만 신뢰한다.
 *
 * 문서: https://developers.portone.io/api/rest-v2/identityVerification
 *       https://developers.portone.io/opi/ko/extra/identity-verification/readme-v2
 */

import { logger } from "./logger";

const PORTONE_V2_API_BASE = "https://api.portone.io";

export type PortoneV2Gender = "MALE" | "FEMALE" | "OTHER";
export type PortoneV2Carrier = "SKT" | "KT" | "LGU" | "SKT_MVNO" | "KT_MVNO" | "LGU_MVNO";
export type PortoneV2Status = "READY" | "VERIFIED" | "FAILED";

export interface PortoneV2VerifiedCustomer {
  id?: string;
  name?: string;
  phoneNumber?: string;
  /** YYYY-MM-DD */
  birthDate?: string;
  gender?: PortoneV2Gender;
  operator?: PortoneV2Carrier;
  ci?: string;
  di?: string;
  isForeigner?: boolean;
}

export interface PortoneV2IdentityVerification {
  status: PortoneV2Status;
  id: string;
  verifiedCustomer?: PortoneV2VerifiedCustomer;
  failure?: { reason?: string; pgCode?: string; pgMessage?: string };
}

function getV2Credentials(): { storeId: string; channelKey: string; apiSecret: string } {
  const storeId = process.env.PORTONE_V2_STORE_ID;
  const channelKey = process.env.PORTONE_V2_CHANNEL_KEY;
  const apiSecret = process.env.PORTONE_V2_API_SECRET;
  if (!storeId || !channelKey || !apiSecret) {
    throw new Error("PORTONE_V2_NOT_CONFIGURED");
  }
  return { storeId, channelKey, apiSecret };
}

/**
 * 브라우저 SDK(@portone/browser-sdk) 초기화에 필요한 공개 설정값.
 * storeId/channelKey는 브라우저에 노출되어도 되는 공개 값이며, API secret은 절대 포함하지 않는다.
 */
export function getPortoneV2ClientConfig(): { storeId: string; channelKey: string } {
  const { storeId, channelKey } = getV2Credentials();
  return { storeId, channelKey };
}

/**
 * 내부 세션 id(sessionId, UUID)로부터 결정론적인 identityVerificationId를 만든다.
 * 클라이언트가 SDK 응답이나 redirect 쿼리스트링으로 다른 값을 제출해도, 서버는 이 함수로
 * 다시 계산한 값만 신뢰하므로 다른 사람의 인증 결과를 자신의 세션에 끼워 넣을 수 없다.
 */
export function deriveIdentityVerificationId(sessionId: string): string {
  return `identity-verification-${sessionId}`;
}

/**
 * identityVerificationId 기준으로 포트원 서버에서 본인인증 결과를 재조회한다.
 * 브라우저(SDK)가 넘긴 결과를 그대로 신뢰하지 않고, 이 서버-서버 호출 결과만을
 * 신뢰해야 위조된 인증을 막을 수 있다.
 */
export async function getIdentityVerification(
  identityVerificationId: string,
): Promise<PortoneV2IdentityVerification> {
  const { apiSecret } = getV2Credentials();

  const res = await fetch(
    `${PORTONE_V2_API_BASE}/identity-verifications/${encodeURIComponent(identityVerificationId)}`,
    {
      method: "GET",
      headers: { Authorization: `PortOne ${apiSecret}` },
      signal: AbortSignal.timeout(10_000),
    },
  );

  const data = (await res.json().catch(() => null)) as
    | (PortoneV2IdentityVerification & { type?: string; message?: string })
    | null;

  if (!res.ok || !data) {
    logger.error(
      { status: res.status, type: data?.type, message: data?.message, identityVerificationId },
      "PortOne V2 getIdentityVerification failed",
    );
    if (res.status === 404) throw new Error("PORTONE_CERTIFICATION_NOT_FOUND");
    throw new Error("PORTONE_V2_API_ERROR");
  }

  return data;
}

const CARRIER_MAP: Record<string, string> = {
  SKT: "skt",
  KT: "kt",
  LGU: "lgu",
  SKT_MVNO: "skt_mvno",
  KT_MVNO: "kt_mvno",
  LGU_MVNO: "lgu_mvno",
};

/** PortOne v2 "SKT"/"KT"/"LGU"/... → 기존 스키마에서 쓰던 소문자 표기로 정규화. */
export function normalizePortoneV2Carrier(operator: string | undefined): string | null {
  if (!operator) return null;
  return CARRIER_MAP[operator] ?? operator.toLowerCase();
}

/** PortOne v2 "MALE"/"FEMALE"/"OTHER" → 기존 스키마의 male/female/unknown 표기로 정규화. */
export function normalizePortoneV2Gender(gender: string | undefined): "male" | "female" | "unknown" {
  if (gender === "MALE") return "male";
  if (gender === "FEMALE") return "female";
  return "unknown";
}
