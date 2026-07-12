/**
 * SSH dynamic-forward (`ssh -D`) SOCKS5 tunnel to a Korean gateway host.
 *
 * The carrier portals (esp. LGU+) gate their OTP dispatch behind reCAPTCHA v3
 * Enterprise scoring. A datacenter-minted reCAPTCHA token is rejected (HTTP 401)
 * regardless of how valid it looks. The fix is to mint the token from a
 * reputable Korean IP — which means BOTH the carrier traffic AND the Google
 * reCAPTCHA traffic must exit from the same Korean host.
 *
 * The upstream authenticated SOCKS5 proxy (SOCKS5_PROXY_URL) cannot tunnel
 * Google (ERR_TUNNEL_CONNECTION_FAILED), which forced a Google bypass and left
 * the token minting from our datacenter IP. An SSH dynamic forward to a Korean
 * gateway does NOT have that limitation: `ssh -D` opens a local, *unauthenticated*
 * SOCKS5 proxy that tunnels everything — Google included — out through the
 * Korean host. Chromium can use an unauthenticated SOCKS5 proxy directly and
 * performs remote (proxy-side) DNS for socks5, so DNS also resolves in Korea.
 *
 * Auth is via an ed25519 private key supplied through the DOTNAME_GATEWAY_SSH_KEY
 * secret. We materialise it to a 0600 file at startup for `ssh -i`.
 *
 * === SSH-over-SOCKS5 relay ===
 * In production (Autoscale), outbound port 65122 may be blocked by the host
 * network. To work around this we create a local TCP relay server that
 * forwards SSH connections through the SOCKS5_PROXY_URL upstream, which can
 * reach the gateway even when the production container cannot reach it directly.
 * SSH then connects to 127.0.0.1:relayPort instead of HOST:PORT directly.
 * Traffic still exits through the gateway IP (registered in Naver's ACL).
 */

import { spawn, type ChildProcess, execSync } from "child_process";
import { writeFileSync } from "fs";
import { tmpdir } from "os";
import path from "path";
import net from "net";
import { SocksClient } from "socks";
import { logger } from "./logger";

// SSH_TUNNEL_HOST / SSH_TUNNEL_PORT 는 반드시 환경변수로 주입해야 합니다.
//
// SSH_TUNNEL_HOST가 "socks5://user:pass@1.2.3.4:port" 같은 URL로 잘못 설정된 경우
// 에러 없이 hostname만 추출한다. 순수 IP/도메인이면 그대로 사용.
function parseHostname(raw: string): string {
  if (!raw) return "";
  try {
    const url = new URL(raw);
    return url.hostname;
  } catch {
    return raw;
  }
}

// SSH_TUNNEL_HOST2 가 있으면 우선 사용 (SSH_TUNNEL_HOST에 SOCKS5 URL이 잘못 설정된 경우 대체)
const HOST =
  process.env.SSH_TUNNEL_HOST2 || parseHostname(process.env.SSH_TUNNEL_HOST || "");
const PORT = process.env.SSH_TUNNEL_PORT || "22";
const USER = process.env.SSH_TUNNEL_USER || "gateway";
// DOTNAME_GATEWAY_SSH_KEY: raw PEM (single-line or multi-line)
// SSH_GATEWAY_KEY_B64: base64-encoded PEM (Replit secret 저장 방식)
const SSH_KEY =
  process.env.DOTNAME_GATEWAY_SSH_KEY ||
  (process.env.SSH_GATEWAY_KEY_B64
    ? Buffer.from(process.env.SSH_GATEWAY_KEY_B64, "base64").toString("utf8")
    : undefined);
const LOCAL_SOCKS_PORT = Number(process.env.SSH_TUNNEL_LOCAL_PORT || "11080");
const KEY_PATH = path.join(tmpdir(), "dotname_gateway_key");

// SOCKS5 upstream used for the relay (same proxy pool entry used by naver-cert)
const SOCKS5_URL = process.env.SOCKS5_PROXY_URL ?? "";

let child: ChildProcess | null = null;
let ready = false;
let shuttingDown = false;
let initPromise: Promise<void> | null = null;

/** Local TCP relay state — set once in doInit(), reused on respawn. */
let relayServer: net.Server | null = null;
let relayPort: number | null = null;

/**
 * Normalise an OpenSSH private key into a valid file body. Handles the common
 * case where a secret store collapses the multi-line key into a single line
 * (newlines replaced by spaces): we strip the armor, remove all whitespace from
 * the base64 body, and re-wrap at 64 chars with a trailing newline.
 */
function normalizeOpenSshKey(raw: string): string {
  const BEGIN = "-----BEGIN OPENSSH PRIVATE KEY-----";
  const END = "-----END OPENSSH PRIVATE KEY-----";
  const trimmed = raw.trim();
  if (trimmed.includes("\n") && trimmed.startsWith(BEGIN)) {
    return trimmed + "\n";
  }
  const b = trimmed.indexOf(BEGIN);
  const e = trimmed.indexOf(END);
  let body = b !== -1 && e !== -1 ? trimmed.substring(b + BEGIN.length, e) : trimmed;
  const b64 = body.replace(/\s+/g, "");
  const wrapped = b64.match(/.{1,64}/g)?.join("\n") ?? b64;
  return `${BEGIN}\n${wrapped}\n${END}\n`;
}

/** TCP-connect probe: resolves true once the local SOCKS port accepts a connection. */
function probePort(timeoutMs: number): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = new net.Socket();
    const done = (ok: boolean) => {
      socket.removeAllListeners();
      socket.destroy();
      resolve(ok);
    };
    socket.setTimeout(timeoutMs);
    socket.once("connect", () => done(true));
    socket.once("timeout", () => done(false));
    socket.once("error", () => done(false));
    socket.connect(LOCAL_SOCKS_PORT, "127.0.0.1");
  });
}

async function waitUntilReady(totalMs: number): Promise<boolean> {
  const deadline = Date.now() + totalMs;
  while (Date.now() < deadline) {
    if (await probePort(1000)) return true;
    await new Promise((r) => setTimeout(r, 500));
  }
  return false;
}

/** Best-effort kill of any stale tunnel from a previous run holding our endpoint. */
function killStaleTunnels(): void {
  try {
    execSync(`pkill -f "ssh -N .*-D 127.0.0.1:${LOCAL_SOCKS_PORT}"`, { stdio: "ignore" });
  } catch {
    // no stale process (pkill exits non-zero) — fine
  }
}

/**
 * Creates a local TCP relay server that forwards every incoming connection to
 * HOST:PORT through the SOCKS5 upstream proxy.
 *
 * This lets SSH reach the gateway even when the production container cannot
 * open outbound connections to port 65122 directly. After the TCP handshake
 * SSH operates normally — all traffic still exits through the gateway's IP,
 * so the Naver ACL entry for that IP remains valid.
 */
async function startSocksRelay(): Promise<number> {
  if (relayServer) return relayPort!;

  const parsed = new URL(SOCKS5_URL);
  const proxyHost = parsed.hostname;
  const proxyPort = Number(parsed.port);
  const userId = decodeURIComponent(parsed.username || "");
  const password = decodeURIComponent(parsed.password || "");

  const server = net.createServer((socket) => {
    SocksClient.createConnection(
      {
        proxy: {
          host: proxyHost,
          port: proxyPort,
          type: 5,
          ...(userId ? { userId, password } : {}),
        },
        command: "connect",
        destination: { host: HOST, port: Number(PORT) },
      },
      (err, info) => {
        if (err || !info) {
          logger.warn({ err: err?.message }, "SSH SOCKS5 relay: upstream connect failed");
          socket.destroy();
          return;
        }
        const upstream = info.socket;
        socket.pipe(upstream);
        upstream.pipe(socket);
        const cleanup = () => {
          socket.destroy();
          upstream.destroy();
        };
        socket.once("error", cleanup);
        socket.once("close", cleanup);
        upstream.once("error", cleanup);
        upstream.once("close", cleanup);
      },
    );
  });

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });

  relayServer = server;
  relayPort = (server.address() as net.AddressInfo).port;
  logger.info(
    {
      relayPort,
      via: `${proxyHost}:${proxyPort}`,
      target: `${HOST}:${PORT}`,
    },
    "SSH SOCKS5 relay ready — SSH will connect via proxy",
  );
  return relayPort;
}

function spawnTunnel(): void {
  if (!SSH_KEY) {
    logger.warn(
      "DOTNAME_GATEWAY_SSH_KEY not set — SSH tunnel disabled (falling back to SOCKS5 proxy pool)",
    );
    return;
  }

  // If a relay is active, SSH connects to 127.0.0.1:relayPort (which forwards
  // to HOST:PORT through SOCKS5). Otherwise it connects to HOST:PORT directly.
  const sshHost = relayPort ? "127.0.0.1" : HOST;
  const sshPort = relayPort ? String(relayPort) : String(PORT);

  const args = [
    "-N",
    "-i",
    KEY_PATH,
    "-o",
    "IdentitiesOnly=yes",
    "-o",
    "StrictHostKeyChecking=no",
    "-o",
    "UserKnownHostsFile=/dev/null",
    "-o",
    "ServerAliveInterval=15",
    "-o",
    "ServerAliveCountMax=3",
    "-o",
    "ExitOnForwardFailure=yes",
    "-o",
    "ConnectTimeout=15",
    "-D",
    `127.0.0.1:${LOCAL_SOCKS_PORT}`,
    "-p",
    sshPort,
    `${USER}@${sshHost}`,
  ];

  logger.info(
    {
      host: HOST,
      port: PORT,
      user: USER,
      localPort: LOCAL_SOCKS_PORT,
      viaRelay: relayPort !== null,
    },
    "Starting SSH tunnel (key auth)",
  );

  child = spawn("ssh", args, { stdio: ["ignore", "pipe", "pipe"] });

  child.stderr?.on("data", (d: Buffer) => {
    const line = d.toString().trim();
    if (line) logger.warn({ ssh: line }, "SSH tunnel stderr");
  });

  child.on("error", (err: NodeJS.ErrnoException) => {
    logger.warn(
      { errCode: err.code, errMsg: err.message },
      "SSH tunnel spawn error — ssh binary not found or unreadable; tunnel disabled",
    );
    ready = false;
    child = null;
  });

  child.on("exit", (code, signal) => {
    ready = false;
    child = null;
    if (shuttingDown) return;
    logger.warn({ code, signal }, "SSH tunnel exited — respawning in 2s");
    setTimeout(() => spawnTunnel(), 2000);
  });
}

async function doInit(): Promise<void> {
  if (!SSH_KEY) {
    spawnTunnel();
    return;
  }
  try {
    writeFileSync(KEY_PATH, normalizeOpenSshKey(SSH_KEY), { mode: 0o600 });
  } catch (err) {
    logger.error(
      { err: err instanceof Error ? err.message : String(err) },
      "Failed to write SSH key file — tunnel disabled",
    );
    return;
  }

  // If SOCKS5_PROXY_URL is configured, set up a TCP relay so SSH can reach the
  // gateway through the proxy. This is required in production containers where
  // direct outbound port 65122 connections are blocked.
  if (SOCKS5_URL && HOST) {
    try {
      await startSocksRelay();
    } catch (err) {
      logger.warn(
        { err: err instanceof Error ? err.message : String(err) },
        "SSH SOCKS5 relay failed to start — trying direct SSH connection",
      );
    }
  }

  killStaleTunnels();
  spawnTunnel();
  ready = await waitUntilReady(25_000);
  if (ready) {
    logger.info(
      { localPort: LOCAL_SOCKS_PORT, host: HOST, viaRelay: relayPort !== null },
      "SSH tunnel ready — Korean SOCKS5 exit (Google + carrier traffic)",
    );
  } else {
    logger.error(
      { viaRelay: relayPort !== null },
      "SSH tunnel failed to become ready within 25s — falling back to SOCKS5 proxy pool",
    );
  }
}

/** Idempotent: starts the tunnel once and waits for it to be ready. */
export function initSshTunnel(): Promise<void> {
  if (!initPromise) initPromise = doInit();
  return initPromise;
}

/**
 * Returns a Playwright proxy config pointing at the local SSH SOCKS5 endpoint,
 * or undefined if the tunnel is not ready (caller should fall back).
 */
export function getSshProxy(): { server: string } | undefined {
  if (!ready) return undefined;
  return { server: `socks5://127.0.0.1:${LOCAL_SOCKS_PORT}` };
}

export function isSshTunnelReady(): boolean {
  return ready;
}

/** True when the SSH gateway host + key are configured (tunnel can be attempted). */
export function isSshConfigured(): boolean {
  return !!(HOST && SSH_KEY);
}

function shutdown(): void {
  shuttingDown = true;
  if (child) {
    try {
      child.kill("SIGTERM");
    } catch {
      // ignore
    }
  }
  if (relayServer) {
    try {
      relayServer.close();
    } catch {
      // ignore
    }
  }
}

process.once("SIGTERM", shutdown);
process.once("SIGINT", shutdown);
process.once("exit", shutdown);
