/**
 * VNC 서버 관리 — x11vnc + WebSocket 프록시
 *
 * Xvfb (:99) 가 이미 실행 중임을 전제로:
 *   1. x11vnc를 :99 디스플레이에 연결해 VNC 서버(5900 포트) 시작
 *   2. WebSocket(경로 /api/vnc-ws)에서 VNC TCP를 투명하게 프록시
 *
 * 클라이언트: noVNC (HTML5) — GET /api/v1/vnc 로 서빙되는 HTML 참고
 */

import { spawn } from "child_process";
import * as net from "net";
import * as http from "http";
import { WebSocketServer, type WebSocket } from "ws";
import { logger } from "./logger";

let vncStarted = false;

/** x11vnc를 백그라운드로 실행 */
function launchX11vnc(): void {
  try {
    const proc = spawn("x11vnc", [
      "-display", ":99",
      "-forever",
      "-nopw",
      "-rfbport", "5900",
      "-shared",
      "-quiet",
      "-noxrecord",
      "-noxfixes",
      "-noxdamage",
    ], { detached: true, stdio: "ignore" });
    proc.unref();
    logger.info({ pid: proc.pid }, "x11vnc 시작 (display :99, port 5900)");
  } catch (e) {
    logger.warn({ err: String(e) }, "x11vnc 시작 실패 — VNC 비활성");
  }
}

/** HTTP server에 WebSocket(/api/vnc-ws) VNC 프록시를 부착 */
function attachVncProxy(server: http.Server): void {
  const wss = new WebSocketServer({ server, path: "/api/vnc-ws" });

  wss.on("connection", (ws: WebSocket) => {
    const vncSocket = net.connect(5900, "127.0.0.1");
    let ready = false;
    const pending: Buffer[] = [];

    vncSocket.on("connect", () => {
      ready = true;
      for (const buf of pending) vncSocket.write(buf);
      pending.length = 0;
    });

    ws.on("message", (data: Buffer | ArrayBuffer | Buffer[]) => {
      const buf = Buffer.isBuffer(data) ? data : Buffer.from(data as ArrayBuffer);
      if (ready) {
        vncSocket.write(buf);
      } else {
        pending.push(buf);
      }
    });

    vncSocket.on("data", (data: Buffer) => {
      if (ws.readyState === ws.OPEN) {
        ws.send(data, { binary: true });
      }
    });

    ws.on("close", () => vncSocket.destroy());
    ws.on("error", () => vncSocket.destroy());
    vncSocket.on("close", () => { try { ws.close(); } catch { /**/ } });
    vncSocket.on("error", (e) => {
      logger.warn({ err: e.message }, "VNC socket error");
      try { ws.close(); } catch { /**/ }
    });
  });

  logger.info("VNC WebSocket 프록시 준비 (/api/vnc-ws)");
}

/**
 * VNC 서버 시작 (한 번만 실행).
 * Express listen 콜백 안에서 반환된 http.Server를 전달합니다.
 */
export async function startVncServer(server: http.Server): Promise<void> {
  if (vncStarted) return;
  vncStarted = true;

  // Xvfb가 없으면 VNC도 의미 없으므로 DISPLAY 체크
  if (!process.env.DISPLAY) {
    logger.warn("DISPLAY 미설정 — VNC 서버 스킵 (headless 모드)");
    return;
  }

  launchX11vnc();
  // x11vnc 소켓이 열릴 때까지 잠시 대기
  await new Promise<void>((res) => setTimeout(res, 1500));
  attachVncProxy(server);
}
