import { SocksProxyAgent } from "socks-proxy-agent";

/**
 * Collects all configured SOCKS5 proxy URLs from environment variables.
 *
 * Convention:
 *   SOCKS5_PROXY_URL   — first proxy (no numeric suffix)
 *   SOCKS5_PROXY_URL2  — second proxy
 *   SOCKS5_PROXY_URL3  — third proxy  (and so on, no upper limit)
 *
 * Proxies can be added at any time without code changes.
 */
export function getAllProxyUrls(): string[] {
  const urls: string[] = [];

  const first = process.env["SOCKS5_PROXY_URL"];
  if (first) urls.push(first);

  let i = 2;
  while (true) {
    const url = process.env[`SOCKS5_PROXY_URL${i}`];
    if (!url) break;
    urls.push(url);
    i++;
  }

  return urls;
}

/**
 * Returns a randomly selected Playwright proxy config from the pool.
 * Returns undefined if no proxies are configured.
 *
 * Playwright supports SOCKS5 proxy credentials via the `username` / `password`
 * fields — they must NOT be embedded in the server string. We split them out
 * here so authenticated proxies work correctly.
 */
export function getRandomPlaywrightProxy():
  | { server: string; username?: string; password?: string }
  | undefined {
  const urls = getAllProxyUrls();
  if (urls.length === 0) {
    console.warn("[proxy] No SOCKS5 proxy configured — using direct connection");
    return undefined;
  }

  const url = urls[Math.floor(Math.random() * urls.length)]!;
  try {
    const parsed = new URL(url);
    const config: { server: string; username?: string; password?: string } = {
      server: `socks5://${parsed.hostname}:${parsed.port}`,
    };
    if (parsed.username) config.username = decodeURIComponent(parsed.username);
    if (parsed.password) config.password = decodeURIComponent(parsed.password);
    return config;
  } catch {
    console.error("[proxy] Failed to parse proxy URL:", url);
    return undefined;
  }
}

/**
 * Returns a SocksProxyAgent for a randomly selected proxy.
 * Use with node-fetch / undici for non-browser outbound requests.
 */
export function getKoreanProxyAgent(): SocksProxyAgent | null {
  const urls = getAllProxyUrls();
  if (urls.length === 0) return null;
  const url = urls[Math.floor(Math.random() * urls.length)]!;
  return new SocksProxyAgent(url);
}

/**
 * @deprecated Use getRandomPlaywrightProxy() instead.
 * Kept for backward compatibility.
 */
export function buildPlaywrightProxy(): { server: string } | undefined {
  return getRandomPlaywrightProxy();
}

/**
 * List of Korean carrier hostnames that require proxy access from outside Korea.
 */
export const KOREAN_CARRIER_HOSTS = [
  "accounts.kt.com",
  "m.kt.com",
  "www.kt.com",
  "pass.kt.com",
  "hauth.kt.com",
  "www.tworld.co.kr",
  "m.tworld.co.kr",
  "auth.skt-id.co.kr",
  "www.lguplus.com",
  "m.lguplus.com",
  "pass.uplus.co.kr",
  "nice.checkplus.co.kr",
  "sv.kica.com.tw",
] as const;
