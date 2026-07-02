/**
 * Local proxy forwarders for authenticated SOCKS5 upstreams.
 *
 * Chromium fundamentally cannot perform SOCKS5 *authentication* — it errors
 * with "Browser does not support socks5 proxy authentication". To work around
 * this we start one local, unauthenticated HTTP proxy per configured SOCKS5
 * upstream (using `proxy-chain`). Chromium connects to the local proxy
 * (http://127.0.0.1:PORT, no auth) and proxy-chain forwards the traffic
 * through the authenticated SOCKS5 upstream.
 *
 * getRandomLocalProxy() returns one of the local proxy URLs at random,
 * preserving the proxy-rotation behaviour of the original pool.
 */

import { Server } from "proxy-chain";
import { getAllProxyUrls } from "./proxy";
import { logger } from "./logger";

const servers: Server[] = [];
let localProxyUrls: string[] = [];
let initPromise: Promise<void> | null = null;

async function doInit(): Promise<void> {
  const upstreams = getAllProxyUrls();
  if (upstreams.length === 0) {
    logger.warn(
      "No SOCKS5 upstream proxies configured — local forwarder disabled (direct connection)",
    );
    return;
  }

  for (const upstream of upstreams) {
    try {
      const server = new Server({
        // port 0 → OS assigns an ephemeral port; server.port is updated after listen()
        port: 0,
        host: "127.0.0.1",
        prepareRequestFunction: () => ({ upstreamProxyUrl: upstream }),
      });
      await server.listen();
      const localUrl = `http://127.0.0.1:${server.port}`;
      localProxyUrls.push(localUrl);
      servers.push(server);
      logger.info(
        { localPort: server.port },
        "Local SOCKS5 forwarder ready (unauthenticated local → authenticated SOCKS5 upstream)",
      );
    } catch (err) {
      logger.error(
        { err: err instanceof Error ? err.message : String(err) },
        "Failed to start local SOCKS5 forwarder for an upstream proxy",
      );
    }
  }
}

/**
 * Initialise the local proxy forwarders. Idempotent — subsequent calls return
 * the same in-flight/settled promise so it is safe to call eagerly at startup
 * and lazily before the first browser context is created.
 */
export function initLocalProxies(): Promise<void> {
  if (!initPromise) initPromise = doInit();
  return initPromise;
}

/**
 * Returns a Playwright proxy config pointing at a randomly selected local
 * forwarder, or undefined if none are available (→ direct connection).
 */
export function getRandomLocalProxy(): { server: string } | undefined {
  if (localProxyUrls.length === 0) return undefined;
  const url = localProxyUrls[Math.floor(Math.random() * localProxyUrls.length)]!;
  return { server: url };
}

export function hasLocalProxies(): boolean {
  return localProxyUrls.length > 0;
}

/** 로컬 포워더 개수 (= 설정된 SOCKS5 업스트림 개수) */
export function localProxyCount(): number {
  return localProxyUrls.length;
}

/**
 * 인덱스로 특정 로컬 포워더를 고정 선택.
 * 인덱스 → 업스트림 매핑(SOCKS5_PROXY_URL=0, SOCKS5_PROXY_URL2=1, ...)은
 * 프로세스 재시작해도 안정적이라, 금융인증서 연결기기 IP 바인딩을 고정하는 데 쓴다.
 */
export function getLocalProxyByIndex(index: number): { server: string } | undefined {
  if (localProxyUrls.length === 0) return undefined;
  const url = localProxyUrls[index % localProxyUrls.length];
  return url ? { server: url } : undefined;
}
