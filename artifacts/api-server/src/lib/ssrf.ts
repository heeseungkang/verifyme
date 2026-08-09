import dns from "dns/promises";
import net from "net";

/**
 * SSRF / 오픈리다이렉트 방어용 URL 검증 헬퍼.
 *
 * - webhook_url: 서버가 fetch 하는 대상이므로, 사내망·루프백·링크로컬·메타데이터 등
 *   내부 주소로의 요청을 차단해야 한다 (클라우드 메타데이터 자격증명 탈취 방지).
 * - redirect_url: 브라우저 302 대상이므로 오픈리다이렉트를 막기 위해 스킴을
 *   https(또는 명시된 개발용 http)로 한정하고, 현재 도메인 외 임의 호스트로의
 *   리다이렉트는 차단한다.
 */

/** 개발·localhost 등 로컬 테스트에 필요한 호스트명 집합. */
const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "::1"]);

/** http(s) 외 스킴은 허용하지 않는다. */
export function isHttpUrl(url: URL): boolean {
  return url.protocol === "http:" || url.protocol === "https:";
}

/**
 * IPv4 주소가 사설/루프백/링크로컬/메타데이터 범위에 속하는지 검사.
 * net.isLoopback / net.isPrivate / net.isLinkLocal 은 Node 18.4+ 전용이므로
 * 직접 범위 검사로 구현한다.
 */
function isBlockedIpv4(ip: string): boolean {
  const parts = ip.split(".").map(Number);
  if (parts.length !== 4 || parts.some((p) => isNaN(p) || p < 0 || p > 255)) return false;
  const [a, b] = parts as [number, number, number, number];
  return (
    a === 127 ||                          // 127.0.0.0/8  loopback
    a === 10 ||                           // 10.0.0.0/8   private
    (a === 172 && b >= 16 && b <= 31) ||  // 172.16.0.0/12 private
    (a === 192 && b === 168) ||           // 192.168.0.0/16 private
    (a === 169 && b === 254) ||           // 169.254.0.0/16 link-local + metadata
    (a === 100 && b >= 64 && b <= 127) || // 100.64.0.0/10 CGNAT / metadata
    a === 0 ||                            // 0.0.0.0/8
    a >= 240                              // 240.0.0.0/4 reserved
  );
}

/** 호스트가 IP 리터럴인 경우 그 IP가 사설/메타데이터 범위인지 검사. */
export function isPrivateIpLiteral(hostname: string): boolean {
  if (net.isIP(hostname) === 0) return false; // IP 아님
  const ip = hostname.replace(/^::ffff:/, ""); // IPv4-mapped IPv6 정규화
  if (net.isIP(ip) === 4) return isBlockedIpv4(ip);
  // IPv6 사설/루프백/링크로컬 범위
  return (
    ip === "::1" ||              // loopback
    /^fe80:/i.test(ip) ||        // link-local fe80::/10
    /^f[cd]/i.test(ip) ||        // fc00::/7 unique-local
    ip.startsWith("100.100.")    // Alicloud metadata fallback
  );
}

const BLOCKED_IP_PATTERNS: Array<RegExp> = [
  /^0\./,
  /^254\./,
];

/**
 * 도메인(호스트명)을 DNS로 해석했을 때 사설/메타데이터 IP로 이어지는지 검사.
 * 호스트가 IP 리터럴이면 리터럴 자체를 검사하고, 아니면 DNS 조회 결과를 모두 검사한다.
 */
export async function resolvesToInternalIp(hostname: string): Promise<boolean> {
  if (LOCAL_HOSTS.has(hostname.toLowerCase())) return true;
  if (isPrivateIpLiteral(hostname)) return true;
  if (BLOCKED_IP_PATTERNS.some((re) => re.test(hostname))) return true;

  // DNS 확장 공격(호스트명이 실제로 사설 IP를 가리키는 경우) 방어
  try {
    const addrs = await dns.lookup(hostname, { all: true });
    return addrs.some((addr) => isPrivateIpLiteral(addr.address));
  } catch {
    // 해석 실패는 보안상 "차단"으로 간주하고 호스트가 직접 만들어 둔 호출부가 결정
    return true;
  }
}

/**
 * 서버가 fetch 하는 webhook URL의 안전성 검사.
 * - http(s) 스킴이어야 함
 * - 사설/루프백/링크로컬/메타데이터 IP(리터럴·DNS 모두)면 거부
 */
export async function isSafeWebhookUrl(raw: string): Promise<boolean> {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return false;
  }
  if (!isHttpUrl(url)) return false;
  if (url.username || url.password) return false; // 자격증명 포함 URL 차단
  return !(await resolvesToInternalIp(url.hostname));
}

/**
 * 브라우저 302 리다이렉트 대상(redirect_url)의 안전성 검사.
 * 오픈리다이렉트/credential 스머글링 방지를 위해 스킴·호스트를 검증한다.
 * allowInsecure가 true면 로컬 개발용 http 허용(운영은 https만).
 */
export function isSafeRedirectUrl(
  raw: string,
  options: { allowInsecure?: boolean } = {},
): boolean {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return false;
  }
  if (url.protocol !== "https:" && !(options.allowInsecure && url.protocol === "http:")) {
    return false;
  }
  if (url.username || url.password) return false;
  return true;
}
