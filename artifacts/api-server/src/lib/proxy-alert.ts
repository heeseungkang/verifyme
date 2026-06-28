/**
 * Rate-limited SOCKS5 proxy failure alerter.
 *
 * 동일한 (통신사 + 오류코드) 조합은 30분 내 중복 알림을 억제한다.
 * 서버 공인 IP는 api.ipify.org 에서 캐싱(5분)해서 가져온다.
 */

import { logger } from "./logger";
import { sendProxyFailureAlert, sendIpChangeAlert } from "./email";

const COOLDOWN_MS = 30 * 60 * 1000;
const IP_CACHE_MS  =  5 * 60 * 1000;

const lastAlertAt = new Map<string, number>();
let cachedIp: string | null = null;
let cachedIpAt = 0;

async function getServerIp(): Promise<string | null> {
  const now = Date.now();
  if (cachedIp && now - cachedIpAt < IP_CACHE_MS) return cachedIp;
  try {
    const res = await fetch("https://api.ipify.org?format=json", { signal: AbortSignal.timeout(5000) });
    const { ip } = (await res.json()) as { ip: string };
    cachedIp  = ip;
    cachedIpAt = now;
    return ip;
  } catch {
    return cachedIp;
  }
}

/**
 * 통신사 자동화 중 SOCKS5/터널 접속 실패를 감지하면 호출한다.
 * 30분 쿨다운 내 같은 (carrier+reason) 조합은 무시된다.
 */
export async function notifyProxyFailure(opts: {
  carrier: string;
  url: string;
  reason: string;
}): Promise<void> {
  const key = `${opts.carrier}:${opts.reason}`;
  const now = Date.now();
  const last = lastAlertAt.get(key) ?? 0;
  if (now - last < COOLDOWN_MS) {
    logger.debug({ key }, "proxy-alert: cooldown — suppressing duplicate alert");
    return;
  }
  lastAlertAt.set(key, now);

  const serverIp = await getServerIp();
  await sendProxyFailureAlert({
    carrier:   opts.carrier,
    failedUrl: opts.url,
    reason:    opts.reason,
    serverIp,
  }).catch((err) => {
    logger.error({ err }, "proxy-alert: failed to send alert email");
  });
}

export { getServerIp };

// ---------------------------------------------------------------------------
// IP 변경 감시 스케줄러 (5분 주기)
// ---------------------------------------------------------------------------
const IP_WATCH_INTERVAL_MS = 5 * 60 * 1000;
let lastKnownIp: string | null = null;
let ipWatcherStarted = false;

export function startIpWatcherScheduler(): void {
  if (ipWatcherStarted) return;
  ipWatcherStarted = true;

  const check = async () => {
    const ip = await getServerIp();
    if (!ip) return;
    if (ip !== lastKnownIp) {
      const oldIp = lastKnownIp;
      lastKnownIp = ip;
      logger.info({ oldIp, newIp: ip }, "ip-watcher: 서버 IP 변경 감지");
      await sendIpChangeAlert({ oldIp, newIp: ip }).catch((err) => {
        logger.error({ err }, "ip-watcher: 알림 메일 발송 실패");
      });
    }
  };

  // 서버 시작 직후 최초 IP 등록 (최초에도 알림 발송)
  check().catch(() => {});
  setInterval(() => { check().catch(() => {}); }, IP_WATCH_INTERVAL_MS);
  logger.info({ intervalMs: IP_WATCH_INTERVAL_MS }, "ip-watcher: IP 변경 감시 스케줄러 시작");
}
