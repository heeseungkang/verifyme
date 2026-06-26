/**
 * SSH dynamic-forward (`ssh -D`) SOCKS5 tunnel to a Korean host.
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
 * server does NOT have that limitation: `ssh -D` opens a local, *unauthenticated*
 * SOCKS5 proxy that tunnels everything — Google included — out through the
 * Korean host. Chromium can use an unauthenticated SOCKS5 proxy directly and
 * performs remote (proxy-side) DNS for socks5, so DNS also resolves in Korea.
 *
 * This module spawns and supervises the `ssh -D` process and exposes the local
 * SOCKS5 endpoint for the browser pool to use.
 */

import { spawn, type ChildProcess, execSync } from "child_process";
import net from "net";
import { logger } from "./logger";

const HOST = process.env.SSH_TUNNEL_HOST || "61.72.254.201";
const PORT = process.env.SSH_TUNNEL_PORT || "22";
const USER = process.env.SSH_TUNNEL_USER || "dotadmin";
const PASSWORD = process.env.DOTNAME_SMSSEND_PASS;
const LOCAL_SOCKS_PORT = Number(process.env.SSH_TUNNEL_LOCAL_PORT || "11080");

let child: ChildProcess | null = null;
let ready = false;
let shuttingDown = false;
let initPromise: Promise<void> | null = null;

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

function spawnTunnel(): void {
  if (!PASSWORD) {
    logger.warn(
      "DOTNAME_SMSSEND_PASS not set — SSH tunnel disabled (falling back to SOCKS5 proxy pool)",
    );
    return;
  }

  const args = [
    "-e", // read password from SSHPASS env (keeps it out of argv / `ps`)
    "ssh",
    "-N",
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
    String(PORT),
    `${USER}@${HOST}`,
  ];

  logger.info({ host: HOST, port: PORT, user: USER, localPort: LOCAL_SOCKS_PORT }, "Starting SSH tunnel");

  child = spawn("sshpass", args, {
    env: { ...process.env, SSHPASS: PASSWORD },
    stdio: ["ignore", "pipe", "pipe"],
  });

  child.stderr?.on("data", (d: Buffer) => {
    const line = d.toString().trim();
    if (line) logger.warn({ ssh: line }, "SSH tunnel stderr");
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
  if (!PASSWORD) {
    spawnTunnel(); // logs the disabled warning
    return;
  }
  killStaleTunnels();
  spawnTunnel();
  ready = await waitUntilReady(25_000);
  if (ready) {
    logger.info(
      { localPort: LOCAL_SOCKS_PORT, host: HOST },
      "SSH tunnel ready — Korean SOCKS5 exit (Google + carrier traffic)",
    );
  } else {
    logger.error("SSH tunnel failed to become ready within 25s — falling back to SOCKS5 proxy pool");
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

function shutdown(): void {
  shuttingDown = true;
  if (child) {
    try {
      child.kill("SIGTERM");
    } catch {
      // ignore
    }
  }
}

process.once("SIGTERM", shutdown);
process.once("SIGINT", shutdown);
process.once("exit", shutdown);
