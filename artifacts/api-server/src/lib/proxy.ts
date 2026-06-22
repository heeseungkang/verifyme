import { SocksProxyAgent } from "socks-proxy-agent";

/**
 * Returns a SocksProxyAgent configured from SOCKS5_PROXY_URL env var,
 * or null if the env var is not set.
 *
 * Use this agent for any outbound HTTP/HTTPS request to Korean carrier
 * sites (KT, SKT, LG U+) that are geo-restricted outside Korea.
 *
 * Usage with node fetch / undici:
 *   const agent = getKoreanProxyAgent();
 *   await fetch(url, { dispatcher: agent ?? undefined });
 *
 * Usage with Playwright:
 *   const agent = getKoreanProxyAgent();
 *   const browser = await chromium.launch({ proxy: buildPlaywrightProxy() });
 */

let _agent: SocksProxyAgent | null | undefined = undefined;

export function getKoreanProxyAgent(): SocksProxyAgent | null {
  if (_agent !== undefined) return _agent;

  const proxyUrl = process.env.SOCKS5_PROXY_URL;
  if (!proxyUrl) {
    console.warn("[proxy] SOCKS5_PROXY_URL is not set — outbound requests will use direct connection");
    _agent = null;
    return null;
  }

  _agent = new SocksProxyAgent(proxyUrl);
  return _agent;
}

/**
 * Returns Playwright-compatible proxy config from SOCKS5_PROXY_URL.
 * Returns undefined if the env var is not set.
 *
 * NOTE: Chromium does not support authenticated SOCKS5 proxies.
 * If the URL contains credentials they are intentionally omitted here —
 * authenticated SOCKS5 would prevent the browser from launching entirely.
 * For production deployments requiring auth, configure an HTTP tunnel
 * (e.g. Privoxy or a local nginx CONNECT proxy) that authenticates to
 * the upstream SOCKS5 and expose it as an HTTP proxy instead.
 */
export function buildPlaywrightProxy(): { server: string } | undefined {
  const proxyUrl = process.env.SOCKS5_PROXY_URL;
  if (!proxyUrl) return undefined;

  try {
    const parsed = new URL(proxyUrl);
    // Strip credentials — Chromium cannot handle SOCKS5 auth
    return {
      server: `socks5://${parsed.hostname}:${parsed.port}`,
    };
  } catch {
    console.error("[proxy] Failed to parse SOCKS5_PROXY_URL:", proxyUrl);
    return undefined;
  }
}

/**
 * List of Korean carrier hostnames that require proxy access from outside Korea.
 */
export const KOREAN_CARRIER_HOSTS = [
  "m.kt.com",
  "www.kt.com",
  "pass.kt.com",
  "www.tworld.co.kr",
  "m.tworld.co.kr",
  "www.lguplus.com",
  "m.lguplus.com",
  "pass.uplus.co.kr",
  "nice.checkplus.co.kr",
  "sv.kica.com.tw",
] as const;
