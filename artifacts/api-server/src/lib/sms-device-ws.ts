/**
 * SMS 발송 기기용 WebSocket 서버
 *
 * Android 앱이 /api/ws/sms-device 에 연결해 상시 대기한다.
 * 새 발송 job이 queued되면 해당 기기(또는 모든 기기)에 즉시 push한다.
 *
 * 메시지 포맷 (서버 → 기기):
 *   { type: "job",      payload: <SmsSendJob> }   — job 전체를 즉시 전달
 *   { type: "poll_now" }                           — "지금 poll하라" 신호
 *   { type: "ping" }                               — 연결 유지용 heartbeat
 *
 * 메시지 포맷 (기기 → 서버):
 *   { type: "auth",   device_id, secret }          — 최초 인증
 *   { type: "pong" }                               — heartbeat 응답
 *   { type: "ack",    job_id }                     — job 수신 확인
 */

import * as http from "http";
import * as crypto from "crypto";
import { WebSocketServer, WebSocket } from "ws";
import { db, smsDevicesTable, smsSendJobsTable } from "@workspace/db";
import { eq, and, isNull } from "drizzle-orm";
import { logger } from "./logger";

interface DeviceSession {
  ws: WebSocket;
  deviceId: string;
  label: string;
  connectedAt: Date;
  lastPongAt: Date;
}

/** 연결된 기기 맵: deviceId → session */
const connectedDevices = new Map<string, DeviceSession>();

const PING_INTERVAL_MS = 30_000;
const PONG_TIMEOUT_MS  = 10_000;

function hmacSha256(secret: string, data: string): string {
  return "sha256=" + crypto.createHmac("sha256", secret).update(data).digest("hex");
}

function timingSafeEqual(a: string, b: string): boolean {
  try {
    if (a.length !== b.length) {
      // 길이가 달라도 timing-safe 비교를 위해 패딩 후 비교
      const la = Buffer.alloc(Math.max(a.length, b.length));
      const lb = Buffer.alloc(Math.max(a.length, b.length));
      Buffer.from(a).copy(la);
      Buffer.from(b).copy(lb);
      return crypto.timingSafeEqual(la, lb);
    }
    return crypto.timingSafeEqual(Buffer.from(a), Buffer.from(b));
  } catch {
    return false;
  }
}

async function authenticateDevice(deviceId: string, secret: string): Promise<{ ok: boolean; label?: string }> {
  if (!deviceId || !secret) return { ok: false };
  const [device] = await db
    .select({ id: smsDevicesTable.id, secret: smsDevicesTable.secret, label: smsDevicesTable.label })
    .from(smsDevicesTable)
    .where(and(eq(smsDevicesTable.id, deviceId), isNull(smsDevicesTable.revokedAt)))
    .limit(1);
  if (!device) return { ok: false };
  if (!timingSafeEqual(device.secret, secret)) return { ok: false };
  return { ok: true, label: device.label };
}

function send(ws: WebSocket, data: object): void {
  if ((ws as { readyState: number }).readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify(data));
  }
}

/** 특정 기기에 job을 push한다 */
export function pushJobToDevice(deviceId: string, job: object): boolean {
  const session = connectedDevices.get(deviceId);
  if (!session) return false;
  send(session.ws, { type: "job", payload: job });
  logger.info({ deviceId, jobId: (job as { id?: string }).id }, "Job pushed via WebSocket");
  return true;
}

/** 특정 기기에 "지금 poll하라" 신호를 보낸다 */
export function triggerPollForDevice(deviceId: string): boolean {
  const session = connectedDevices.get(deviceId);
  if (!session) return false;
  send(session.ws, { type: "poll_now" });
  logger.info({ deviceId }, "Poll trigger sent via WebSocket");
  return true;
}

/** 연결된 모든 기기에 "지금 poll하라" 신호를 보낸다 */
export function triggerPollAll(): number {
  let count = 0;
  for (const [, session] of connectedDevices) {
    send(session.ws, { type: "poll_now" });
    count++;
  }
  return count;
}

/** 연결 중인 기기 목록 반환 */
export function getConnectedDevices(): Array<{ deviceId: string; label: string; connectedAt: Date; lastPongAt: Date }> {
  return [...connectedDevices.values()].map((s) => ({
    deviceId: s.deviceId,
    label: s.label,
    connectedAt: s.connectedAt,
    lastPongAt: s.lastPongAt,
  }));
}

export function startSmsDeviceWs(server: http.Server): void {
  const wss = new WebSocketServer({ server, path: "/api/ws/sms-device" });

  wss.on("connection", (ws: WebSocket, req) => {
    const ip = req.socket.remoteAddress ?? "unknown";
    logger.info({ ip }, "SMS device WebSocket connected (unauthenticated)");

    let authenticated = false;
    let deviceId: string | null = null;
    let pingTimer: ReturnType<typeof setInterval> | null = null;
    let pongTimeout: ReturnType<typeof setTimeout> | null = null;

    const authTimeout = setTimeout(() => {
      if (!authenticated) {
        logger.warn({ ip }, "SMS device WS: auth timeout, closing");
        ws.close(4001, "Authentication timeout");
      }
    }, 10_000);

    // heartbeat 루프
    function startHeartbeat() {
      pingTimer = setInterval(() => {
        send(ws, { type: "ping" });
        pongTimeout = setTimeout(() => {
          logger.warn({ deviceId }, "SMS device WS: pong timeout, closing");
          ws.terminate();
        }, PONG_TIMEOUT_MS);
      }, PING_INTERVAL_MS);
    }

    ws.on("message", async (raw) => {
      let msg: { type: string; device_id?: string; secret?: string; job_id?: string };
      try {
        msg = JSON.parse(raw.toString()) as typeof msg;
      } catch {
        ws.close(4002, "Invalid JSON");
        return;
      }

      if (msg.type === "auth") {
        clearTimeout(authTimeout);
        const result = await authenticateDevice(msg.device_id ?? "", msg.secret ?? "");
        if (!result.ok) {
          logger.warn({ ip, deviceId: msg.device_id }, "SMS device WS: auth failed");
          ws.close(4003, "Authentication failed");
          return;
        }
        authenticated = true;
        deviceId = msg.device_id!;
        connectedDevices.set(deviceId, {
          ws,
          deviceId,
          label: result.label ?? deviceId,
          connectedAt: new Date(),
          lastPongAt: new Date(),
        });
        logger.info({ deviceId, ip }, "SMS device WS: authenticated");
        send(ws, { type: "auth_ok", device_id: deviceId });
        startHeartbeat();
        return;
      }

      if (!authenticated) {
        ws.close(4001, "Not authenticated");
        return;
      }

      if (msg.type === "pong") {
        if (pongTimeout) { clearTimeout(pongTimeout); pongTimeout = null; }
        const session = deviceId ? connectedDevices.get(deviceId) : null;
        if (session) session.lastPongAt = new Date();
        // lastSeenAt 업데이트 (비동기, fire-and-forget)
        if (deviceId) {
          void db.update(smsDevicesTable)
            .set({ lastSeenAt: new Date() })
            .where(eq(smsDevicesTable.id, deviceId))
            .catch(() => {});
        }
        return;
      }

      if (msg.type === "ack") {
        logger.info({ deviceId, jobId: msg.job_id }, "SMS device WS: job ack received");
        return;
      }
    });

    ws.on("close", () => {
      if (pingTimer) clearInterval(pingTimer);
      if (pongTimeout) clearTimeout(pongTimeout);
      clearTimeout(authTimeout);
      if (deviceId) {
        connectedDevices.delete(deviceId);
        logger.info({ deviceId }, "SMS device WS: disconnected");
      }
    });

    ws.on("error", (err) => {
      logger.warn({ err: err.message, deviceId }, "SMS device WS error");
    });
  });

  logger.info("SMS device WebSocket server ready at /api/ws/sms-device");
}
