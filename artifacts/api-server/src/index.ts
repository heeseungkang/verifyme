import "./lib/socks-override"; // SocksClient 패치: groot-gw.account.lguplus.com → 13.124.101.92 (Cloudflare 우회)
import app from "./app";
import { logger } from "./lib/logger";
import { startSessionCleanupScheduler } from "./lib/session-cleanup";
import { startSmsProbeScheduler } from "./lib/sms-probe-scheduler";
import { startIpWatcherScheduler } from "./lib/proxy-alert";
import { initLocalProxies } from "./lib/local-proxy";

const rawPort = process.env["PORT"];

if (!rawPort) {
  throw new Error(
    "PORT environment variable is required but was not provided.",
  );
}

const port = Number(rawPort);

if (Number.isNaN(port) || port <= 0) {
  throw new Error(`Invalid PORT value: "${rawPort}"`);
}

app.listen(port, (err) => {
  if (err) {
    logger.error({ err }, "Error listening on port");
    process.exit(1);
  }

  logger.info({ port }, "Server listening");
  startSessionCleanupScheduler();
  startSmsProbeScheduler();
  startIpWatcherScheduler();

  // Start local SOCKS5 forwarders so Chromium (which cannot do SOCKS5 auth)
  // can reach Korean carrier sites through the authenticated upstream proxies.
  initLocalProxies().catch((e) => {
    logger.error({ err: e instanceof Error ? e.message : String(e) }, "Local proxy init failed");
  });
});
