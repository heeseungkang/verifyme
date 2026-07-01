/**
 * VNC WebSocket 프록시
 *
 * x11vnc는 "Browser VNC (port 5900)" 워크플로에서 독립적으로 관리한다.
 * (두 프로세스가 동시에 x11vnc를 시작하면 포트 충돌 발생)
 *
 * 이 모듈은 /api/vnc-ws WebSocket ↔ localhost:5900(VNC TCP) 프록시만 담당한다.
 * 연결 재시도: x11vnc가 아직 준비되지 않았으면 ws.close()로 클라이언트에 알린다.
 */

import * as net from "net";
import * as http from "http";
import { WebSocketServer, type WebSocket } from "ws";
import { logger } from "./logger";

let wsAttached = false;

function attachVncProxy(server: http.Server): void {
  if (wsAttached) return;
  wsAttached = true;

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
      if ((ws as unknown as { readyState: number }).readyState === 1 /* OPEN */) {
        ws.send(data, { binary: true });
      }
    });

    ws.on("close", () => vncSocket.destroy());
    ws.on("error", () => vncSocket.destroy());
    vncSocket.on("close", () => { try { ws.close(); } catch { /**/ } });
    vncSocket.on("error", (e) => {
      logger.debug({ err: e.message }, "VNC socket error (x11vnc가 아직 준비 안 됨)");
      try { ws.close(); } catch { /**/ }
    });
  });

  logger.info("VNC WebSocket 프록시 준비 (/api/vnc-ws → localhost:5900)");
}

export async function startVncServer(server: http.Server): Promise<void> {
  attachVncProxy(server);
}
