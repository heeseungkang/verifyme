import "./lib/socks-override"; // SocksClient 패치: groot-gw.account.lguplus.com → 13.124.101.92 (Cloudflare 우회)
import app from "./app";
import { logger } from "./lib/logger";
import { runMigrations } from "./lib/run-migrations";
import { startSessionCleanupScheduler } from "./lib/session-cleanup";
import { startSmsProbeScheduler } from "./lib/sms-probe-scheduler";
import { startIpWatcherScheduler } from "./lib/proxy-alert";
import { initLocalProxies } from "./lib/local-proxy";
import { restoreProfileFromStorage } from "./lib/profile-storage";
import { getProfileDir } from "./lib/id-card-automation";
import { startVncServer } from "./lib/vnc-server";
import { initSshTunnel, isSshConfigured } from "./lib/ssh-tunnel";
import { startSmsDeviceWs } from "./lib/sms-device-ws";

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

// Apply any pending SQL migrations before accepting traffic.
// Migrations are idempotent (IF NOT EXISTS / tracking table) so this is safe
// to run on every startup, including restarts with no pending migrations.
await runMigrations().catch((err) => {
  logger.error({ err: String(err) }, "Database migration failed — aborting startup");
  process.exit(1);
});

const server = app.listen(port, (err) => {
  if (err) {
    logger.error({ err }, "Error listening on port");
    process.exit(1);
  }

  logger.info({ port }, "Server listening");
  startSessionCleanupScheduler();
  startSmsProbeScheduler();
  startIpWatcherScheduler();
  startSmsDeviceWs(server);

  // VNC 서버 시작 (x11vnc + WebSocket 프록시) — 개발 환경에서만 활성
  if (process.env.NODE_ENV !== "production") {
    startVncServer(server).catch((e) => {
      logger.warn({ err: String(e) }, "VNC 서버 시작 실패 (무시)");
    });
  }

  // 금융인증서 브라우저 프로필 복원 (컨테이너 재시작 후 Object Storage에서 복구)
  restoreProfileFromStorage(getProfileDir()).catch((e) => {
    logger.warn({ err: String(e) }, "금융인증서 프로필 복원 실패 (setup 필요할 수 있음)");
  });

  // Start local SOCKS5 forwarders so Chromium (which cannot do SOCKS5 auth)
  // can reach Korean carrier sites through the authenticated upstream proxies.
  initLocalProxies().catch((e) => {
    logger.error({ err: e instanceof Error ? e.message : String(e) }, "Local proxy init failed");
  });

  // 네이버 인증서 API는 등록된 고정 IP(ACL)에서만 호출을 허용하므로, SSH 게이트웨이
  // 정보(SSH_TUNNEL_HOST + DOTNAME_GATEWAY_SSH_KEY/SSH_GATEWAY_KEY_B64)가 설정돼
  // 있으면 서버 기동 시 항상 터널을 미리 열어 둔다 (naver-idverify 라우트는
  // 이 터널이 준비돼 있어야만 요청을 보낸다).
  if (isSshConfigured()) {
    initSshTunnel().catch((e) => {
      logger.error({ err: e instanceof Error ? e.message : String(e) }, "SSH 터널 초기화 실패");
    });
  }
});
