/**
 * 네이버 인증서 Profile 방식 API 클라이언트 (인증 요청 / 상태 조회 / 결과 조회).
 *
 * 스펙 출처: 네이버 인증서 간편인증 연동 가이드 V3.3.0 (Profile 방식) — 대외비 PDF.
 * - 인증 요청 API:    POST https://nsign-gw.naver.com/sign/v3/ekyc/plugin
 * - 인증 상태 조회 API: GET  https://nsign-gw.naver.com/sign/v3/ekyc/plugin/status?txId=...
 * - 인증 결과 조회 API: GET  https://nsign-gw.naver.com/sign/v3/ekyc/plugin/result?txId=...
 *
 * 요청 본문의 realName/birthday/mobile 은 AES256/CBC/PKCS5로 암호화해야 한다 (가이드 부록 1):
 *   - 키: SHA256(clientSecret) 해시값 32바이트를 그대로 AES-256 키로 사용
 *   - IV: 고정값 "6C2Syq8tbK3eApue" (UTF-8 16바이트)
 *   - 평문 UTF-8 → AES256/CBC/PKCS5Padding 암호화 → Base64
 *   (Node의 aes-256-cbc 기본 패딩은 PKCS7이며 AES 블록에서는 PKCS5와 바이트 단위로 동일하다)
 *
 * 모든 호출은 네이버 인증서 API ACL(허용 IP 주소 목록)에 등록된 고정 IP에서만 허용된다
 * (403 not_allowed_address). 이 프로젝트는 SSH 터널(ssh-tunnel.ts, 고정 IP)을 그 용도로 쓰고
 * 있으므로, 터널이 준비되지 않았으면 SOCKS5 프록시 풀로 대체하지 않고 즉시 실패시킨다 —
 * 네이버 ACL에는 SSH 게이트웨이 IP만 등록되어 있기 때문에 다른 출구로 나가면 100% 거부된다.
 */

import https from "https";
import crypto from "crypto";
import { SocksProxyAgent } from "socks-proxy-agent";
import { isSshTunnelReady } from "./ssh-tunnel";
import { logger } from "./logger";

const HOST = "nsign-gw.naver.com";
const AES_IV = Buffer.from("6C2Syq8tbK3eApue", "utf8");

export class NaverCertTunnelUnavailableError extends Error {
  constructor() {
    super("SSH_TUNNEL_NOT_READY");
    this.name = "NaverCertTunnelUnavailableError";
  }
}

function getAgent(): SocksProxyAgent {
  // 1순위: SSH 터널(고정 한국 IP 출구). 준비된 경우에만 사용.
  if (isSshTunnelReady()) {
    const localPort = Number(process.env.SSH_TUNNEL_LOCAL_PORT || "11080");
    return new SocksProxyAgent(`socks5://127.0.0.1:${localPort}`);
  }

  // 2순위: SOCKS5_PROXY_URL 직접 사용.
  // SSH 게이트웨이가 중단됐거나 재설정이 필요한 경우 폴백.
  // 해당 프록시 출구 IP가 네이버 인증서 API ACL에 등록되어 있으면 정상 동작,
  // 아니면 Naver가 not_allowed_address 를 반환 → 상위 핸들러가 명확한 오류 반환.
  const socks5Url = process.env.SOCKS5_PROXY_URL;
  if (socks5Url) {
    logger.warn(
      { proxyUrl: socks5Url.replace(/:\/\/[^@]+@/, "://<redacted>@") },
      "SSH 터널 미준비 — SOCKS5 프록시로 네이버 API 직접 시도",
    );
    return new SocksProxyAgent(socks5Url);
  }

  throw new NaverCertTunnelUnavailableError();
}

/** SHA256(clientSecret) 32바이트를 AES-256 키로 그대로 사용 (부록 1). */
function deriveKey(clientSecret: string): Buffer {
  return crypto.createHash("sha256").update(clientSecret, "utf8").digest();
}

/** AES256/CBC/PKCS5 암호화 → Base64. */
export function encryptField(plain: string, clientSecret: string): string {
  const key = deriveKey(clientSecret);
  const cipher = crypto.createCipheriv("aes-256-cbc", key, AES_IV);
  return Buffer.concat([cipher.update(plain, "utf8"), cipher.final()]).toString("base64");
}

/** AES256/CBC/PKCS5 복호화. */
export function decryptField(encB64: string, clientSecret: string): string {
  const key = deriveKey(clientSecret);
  const decipher = crypto.createDecipheriv("aes-256-cbc", key, AES_IV);
  return Buffer.concat([decipher.update(Buffer.from(encB64, "base64")), decipher.final()]).toString(
    "utf8",
  );
}

/** 전화번호를 E.164 형식으로 변환 (01012345678 → +821012345678). */
export function toE164(phone: string): string {
  const digits = phone.replace(/[^0-9]/g, "");
  const local = digits.startsWith("0") ? digits.slice(1) : digits;
  return `+82${local}`;
}

function buildAuthHeaders(clientId: string, clientSecret: string): Record<string, string> {
  const nonce = crypto.randomBytes(24).toString("hex").slice(0, 32);
  const timestamp = Date.now();
  const signature = crypto
    .createHmac("sha256", clientSecret)
    .update(`${nonce}-${timestamp}`, "utf8")
    .digest("base64");
  return {
    "X-Naver-Client-Id": clientId,
    "X-Naver-Nonce": nonce,
    "X-Naver-Timestamp": String(timestamp),
    "X-Naver-Signature": signature,
  };
}

function httpRequest<T>(
  options: https.RequestOptions,
  body?: string,
): Promise<{ status: number; json: T }> {
  return new Promise((resolve, reject) => {
    const req = https.request(options, (res) => {
      let raw = "";
      res.on("data", (c: Buffer) => {
        raw += c.toString("utf8");
      });
      res.on("end", () => {
        try {
          resolve({ status: res.statusCode ?? 0, json: raw ? (JSON.parse(raw) as T) : ({} as T) });
        } catch (err) {
          reject(new Error(`네이버 인증서 API 응답 파싱 실패: ${String(err)}`));
        }
      });
    });
    req.on("error", reject);
    req.setTimeout(20_000, () => req.destroy(new Error("네이버 인증서 API 타임아웃")));
    if (body) req.write(body);
    req.end();
  });
}

export type DeviceCode = "PC" | "MO" | "TB";

export interface RequestAuthParams {
  clientId: string;
  clientSecret: string;
  realName: string;
  /** yyyyMMdd */
  birthday: string;
  /** 원본 국내 번호 (E.164 변환은 내부에서 수행) */
  mobile: string;
  deviceCode: DeviceCode;
}

export interface RequestAuthResult {
  txId: string;
  rtnMsg?: string;
  appSchemeUrl?: string;
}

export async function requestAuth(params: RequestAuthParams): Promise<RequestAuthResult> {
  const { clientId, clientSecret, realName, birthday, mobile, deviceCode } = params;
  const body = JSON.stringify({
    realName: encryptField(realName, clientSecret),
    birthday: encryptField(birthday, clientSecret),
    mobile: encryptField(toE164(mobile), clientSecret),
    templateCode: "selfAuth_v1",
    deviceBrowser: "WB",
    deviceCode,
    cipher: "aes256",
  });

  const headers = {
    ...buildAuthHeaders(clientId, clientSecret),
    "Content-Type": "application/json",
    "Content-Length": Buffer.byteLength(body).toString(),
  };

  const { status, json } = await httpRequest<{ txId?: string; rtnMsg?: string; appSchemeUrl?: string }>(
    {
      hostname: HOST,
      port: 443,
      path: "/sign/v3/ekyc/plugin",
      method: "POST",
      headers,
      agent: getAgent(),
    },
    body,
  );

  if (status !== 200 || !json.txId) {
    logger.warn({ status, rtnMsg: json.rtnMsg }, "네이버 인증서 인증 요청 API 실패");
    throw new Error(json.rtnMsg ?? `HTTP_${status}`);
  }

  return { txId: json.txId, rtnMsg: json.rtnMsg, appSchemeUrl: json.appSchemeUrl };
}

export type AuthStatus = "success" | "pending" | "cancel";

export async function getAuthStatus(
  clientId: string,
  clientSecret: string,
  txId: string,
): Promise<AuthStatus> {
  const headers = { ...buildAuthHeaders(clientId, clientSecret), "Content-Type": "application/json" };
  const { status, json } = await httpRequest<{ authStatus?: AuthStatus; rtnMsg?: string }>({
    hostname: HOST,
    port: 443,
    path: `/sign/v3/ekyc/plugin/status?txId=${encodeURIComponent(txId)}`,
    method: "GET",
    headers,
    agent: getAgent(),
  });

  if (status !== 200 || !json.authStatus) {
    throw new Error(json.rtnMsg ?? `HTTP_${status}`);
  }
  return json.authStatus;
}

export interface AuthResultProfile {
  ci?: string;
  name?: string;
  birthYear?: string;
  /** MMdd */
  birthDate?: string;
  mobile?: string;
  mobileE164?: string;
  email?: string;
  /** "Y" | "N" */
  foreign?: string;
  /** "M" | "F" */
  gender?: string;
}

export interface AuthResult {
  txId: string;
  authResult: "success" | "pending" | "cancel";
  profile?: AuthResultProfile;
  cmsSignedDataList?: string[];
}

/**
 * 주의: 인증 완료(성공/취소) 후에는 이 API를 딱 1번만 호출할 수 있다 — 재호출 시
 * invalid_tx_id 오류가 응답된다. 호출부(routes/naver-idverify.ts)에서 세션당 단일
 * 비행(single-flight) 가드로 동시 폴링 요청의 중복 호출을 막아야 한다.
 */
export async function getAuthResult(
  clientId: string,
  clientSecret: string,
  txId: string,
): Promise<AuthResult> {
  const headers = { ...buildAuthHeaders(clientId, clientSecret), "Content-Type": "application/json" };
  const { status, json } = await httpRequest<{
    txId?: string;
    authResult?: "success" | "pending" | "cancel";
    rtnMsg?: string;
    profile?: Record<string, string>;
    cmsSignedDataList?: string[];
  }>({
    hostname: HOST,
    port: 443,
    path: `/sign/v3/ekyc/plugin/result?txId=${encodeURIComponent(txId)}&respEncryption=true`,
    method: "GET",
    headers,
    agent: getAgent(),
  });

  if (status !== 200 || !json.authResult) {
    throw new Error(json.rtnMsg ?? `HTTP_${status}`);
  }

  let profile: AuthResultProfile | undefined;
  if (json.profile) {
    profile = {};
    for (const [k, v] of Object.entries(json.profile)) {
      if (typeof v !== "string" || !v) continue;
      try {
        (profile as Record<string, string>)[k] = decryptField(v, clientSecret);
      } catch {
        // respEncryption=true를 요청했지만 값이 이미 평문인 예외 케이스 대비 — 원본 유지
        (profile as Record<string, string>)[k] = v;
      }
    }
  }

  return {
    txId: json.txId ?? txId,
    authResult: json.authResult,
    profile,
    cmsSignedDataList: json.cmsSignedDataList,
  };
}
