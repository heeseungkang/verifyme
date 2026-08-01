/**
 * RCS/SMS 발송 큐 라우트
 *
 * POST /v1/sms/jobs/poll         — Android 기기가 pending job 가져가기 (기기 HMAC 인증)
 * POST /v1/sms/jobs/:id/result   — 발송 결과 보고 (sent/failed/submitted/confirmed)
 * GET  /v1/admin/sms/daily-count — 관리자: 오늘 발송 건수 (상태별)
 * POST /v1/admin/sms/queue       — 관리자: 발송 작업 등록 (API key 인증)
 * POST /v1/admin/sms/webhook     — 외부 시스템: webhook으로 발송 요청
 * POST /v1/device/push-trigger   — 특정 기기에 즉시 poll 신호 (관리자 또는 기기 인증)
 * GET  /v1/admin/sms/jobs        — 관리자: job 목록 조회
 * GET  /v1/admin/sms/ws-devices  — 관리자: WebSocket 연결 중인 기기 목록
 */

import { Router } from "express";
import { z } from "zod";
import crypto from "crypto";
import { db, smsSendJobsTable, smsDevicesTable } from "@workspace/db";
import {
  eq, and, isNull, sql, or, lt, desc, gte,
} from "drizzle-orm";
import { requireApiKey, type ApiKeyRequest } from "../middlewares/requireApiKey";
import { requireJwt, type AuthRequest } from "../middlewares/requireJwt";
import { logger } from "../lib/logger";
import { pushJobToDevice, triggerPollForDevice, triggerPollAll, getConnectedDevices } from "../lib/sms-device-ws";

const router = Router();

// ---------------------------------------------------------------------------
// 기기 HMAC 인증 헬퍼 (기존 sms.ts의 verifyWebhookSignature와 동일 패턴)
// ---------------------------------------------------------------------------
async function verifyDeviceAuth(
  rawBody: string,
  signature: string,
  deviceIdHeader: string,
): Promise<{ ok: boolean; deviceId?: string; deviceLabel?: string }> {
  if (!signature) return { ok: false };

  const matches = (secret: string): boolean => {
    const expected = "sha256=" + crypto.createHmac("sha256", secret).update(rawBody).digest("hex");
    try {
      return crypto.timingSafeEqual(Buffer.from(signature), Buffer.from(expected));
    } catch { return false; }
  };

  if (deviceIdHeader && /^[0-9a-f-]{36}$/i.test(deviceIdHeader)) {
    const [device] = await db
      .select({ id: smsDevicesTable.id, secret: smsDevicesTable.secret, label: smsDevicesTable.label })
      .from(smsDevicesTable)
      .where(and(eq(smsDevicesTable.id, deviceIdHeader), isNull(smsDevicesTable.revokedAt)))
      .limit(1);
    if (device && matches(device.secret)) return { ok: true, deviceId: device.id, deviceLabel: device.label };
    return { ok: false };
  }

  // Fallback: 전체 활성 기기 순회
  const devices = await db
    .select({ id: smsDevicesTable.id, secret: smsDevicesTable.secret, label: smsDevicesTable.label })
    .from(smsDevicesTable)
    .where(isNull(smsDevicesTable.revokedAt));
  for (const device of devices) {
    if (matches(device.secret)) return { ok: true, deviceId: device.id, deviceLabel: device.label };
  }
  return { ok: false };
}

// ---------------------------------------------------------------------------
// 공통: job claim 만료된 것들을 queued로 되돌리기 (재할당)
// ---------------------------------------------------------------------------
async function reclaimExpiredJobs(): Promise<void> {
  const now = new Date();
  await db
    .update(smsSendJobsTable)
    .set({ status: "queued", claimedByDeviceId: null, claimExpiresAt: null, claimedAt: null, updatedAt: now })
    .where(
      and(
        eq(smsSendJobsTable.status, "claimed"),
        lt(smsSendJobsTable.claimExpiresAt, now),
      ),
    );
}

// ---------------------------------------------------------------------------
// POST /v1/sms/jobs/poll — Android 앱이 pending job 가져가기
// ---------------------------------------------------------------------------
router.post("/v1/sms/jobs/poll", async (req, res) => {
  const rawBody = req.rawBody?.toString("utf8") ?? JSON.stringify(req.body);
  const signature = String(req.headers["x-signature"] ?? req.headers["x-webhook-signature"] ?? "");
  const deviceIdHeader = String(req.headers["x-device-id"] ?? "");

  const auth = await verifyDeviceAuth(rawBody, signature, deviceIdHeader);
  if (!auth.ok) {
    res.status(401).json({ error: "Invalid device authentication" });
    return;
  }

  // 만료된 claim 먼저 재할당
  await reclaimExpiredJobs();

  const now = new Date();
  const sendAtCondition = or(
    isNull(smsSendJobsTable.sendAt),
    lt(smsSendJobsTable.sendAt, now),
  );

  // queued 또는 retry_wait(재시도 대기) 상태 중 가장 우선순위 높은 job 1건
  const [job] = await db
    .select()
    .from(smsSendJobsTable)
    .where(
      and(
        or(eq(smsSendJobsTable.status, "queued"), eq(smsSendJobsTable.status, "pushed")),
        sendAtCondition,
      ),
    )
    .orderBy(
      sql`CASE priority WHEN 'high' THEN 0 WHEN 'normal' THEN 1 ELSE 2 END`,
      smsSendJobsTable.createdAt,
    )
    .limit(1);

  if (!job) {
    res.json({ job: null });
    return;
  }

  // claim: 3분간 이 기기가 발송 책임
  const claimExpiresAt = new Date(now.getTime() + 3 * 60_000);
  await db
    .update(smsSendJobsTable)
    .set({
      status: "claimed",
      claimedByDeviceId: auth.deviceId ?? null,
      claimedAt: now,
      claimExpiresAt,
      updatedAt: now,
    })
    .where(and(eq(smsSendJobsTable.id, job.id), or(eq(smsSendJobsTable.status, "queued"), eq(smsSendJobsTable.status, "pushed"))));

  // 반환 (message는 마스킹 없이)
  res.json({
    job: {
      job_id: job.id,
      recipient: job.recipient,
      message: job.message,
      send_type: job.sendType,
      priority: job.priority,
      requested_at: job.createdAt,
      send_at: job.sendAt,
      retry_count: job.retryCount,
      max_retries: job.maxRetries,
    },
  });
});

// ---------------------------------------------------------------------------
// POST /v1/sms/jobs/:id/result — 발송 결과 보고
// ---------------------------------------------------------------------------
router.post("/v1/sms/jobs/:id/result", async (req, res) => {
  const rawBody = req.rawBody?.toString("utf8") ?? JSON.stringify(req.body);
  const signature = String(req.headers["x-signature"] ?? req.headers["x-webhook-signature"] ?? "");
  const deviceIdHeader = String(req.headers["x-device-id"] ?? "");

  const auth = await verifyDeviceAuth(rawBody, signature, deviceIdHeader);
  if (!auth.ok) {
    res.status(401).json({ error: "Invalid device authentication" });
    return;
  }

  const { id } = req.params;
  const parsed = z
    .object({
      status: z.enum(["sent", "failed", "submitted", "confirmed", "retry"]),
      send_type: z.enum(["rcs", "sms", "unknown"]).optional(),
      error_message: z.string().max(500).optional(),
      sent_at: z.string().optional(),
    })
    .safeParse(req.body);

  if (!parsed.success) {
    res.status(400).json({ error: "Invalid result payload", details: parsed.error.flatten() });
    return;
  }

  const { status, send_type, error_message, sent_at } = parsed.data;
  const now = new Date();

  const [job] = await db
    .select({ id: smsSendJobsTable.id, status: smsSendJobsTable.status, retryCount: smsSendJobsTable.retryCount, maxRetries: smsSendJobsTable.maxRetries })
    .from(smsSendJobsTable)
    .where(eq(smsSendJobsTable.id, id!))
    .limit(1);

  if (!job) {
    res.status(404).json({ error: "Job not found" });
    return;
  }

  let newStatus: string = status;
  if (status === "retry") {
    newStatus = (job.retryCount < job.maxRetries) ? "queued" : "failed";
  }

  await db
    .update(smsSendJobsTable)
    .set({
      status: newStatus,
      sendType: send_type ?? job.status,
      errorMessage: error_message ?? null,
      sentAt: status === "sent" || status === "confirmed" ? (sent_at ? new Date(sent_at) : now) : null,
      failedAt: newStatus === "failed" ? now : null,
      retryCount: status === "retry" ? job.retryCount + 1 : job.retryCount,
      updatedAt: now,
      claimExpiresAt: null,
    })
    .where(eq(smsSendJobsTable.id, id!));

  logger.info({ jobId: id, status: newStatus, sendType: send_type, deviceId: auth.deviceId }, "SMS job result reported");
  res.json({ ok: true, status: newStatus });
});

// ---------------------------------------------------------------------------
// GET /v1/admin/sms/daily-count — 오늘 발송 건수 (관리자)
// ---------------------------------------------------------------------------
router.get(
  "/v1/admin/sms/daily-count",
  requireApiKey("sms"),
  async (_req: ApiKeyRequest, res) => {
    const todayStart = new Date();
    todayStart.setHours(0, 0, 0, 0);

    const rows = await db
      .select({ status: smsSendJobsTable.status, count: sql<number>`cast(count(*) as int)` })
      .from(smsSendJobsTable)
      .where(gte(smsSendJobsTable.createdAt, todayStart))
      .groupBy(smsSendJobsTable.status);

    const counts: Record<string, number> = {};
    let total = 0;
    for (const row of rows) {
      counts[row.status] = row.count;
      total += row.count;
    }

    res.json({
      date: todayStart.toISOString().split("T")[0],
      total,
      by_status: counts,
      sent: counts["sent"] ?? 0,
      failed: counts["failed"] ?? 0,
      pending: (counts["queued"] ?? 0) + (counts["pushed"] ?? 0) + (counts["claimed"] ?? 0),
    });
  },
);

// ---------------------------------------------------------------------------
// 내부 헬퍼: job 등록 + WebSocket push
// ---------------------------------------------------------------------------
async function queueJob(params: {
  recipient: string;
  message: string;
  requestId?: string;
  sendAt?: string;
  priority?: string;
  fallbackSms?: string;
  source?: string;
  deviceId?: string;
}): Promise<{ status: "accepted" | "duplicate"; jobId?: string; existing?: boolean }> {

  // request_id 중복 확인
  if (params.requestId) {
    const [existing] = await db
      .select({ id: smsSendJobsTable.id })
      .from(smsSendJobsTable)
      .where(eq(smsSendJobsTable.requestId, params.requestId))
      .limit(1);
    if (existing) return { status: "duplicate", jobId: existing.id, existing: true };
  }

  const [inserted] = await db
    .insert(smsSendJobsTable)
    .values({
      recipient: params.recipient,
      message: params.message,
      requestId: params.requestId ?? null,
      sendAt: params.sendAt ? new Date(params.sendAt) : null,
      priority: (params.priority as "high" | "normal" | "low") ?? "normal",
      fallbackSms: params.fallbackSms ?? null,
      source: params.source ?? "api",
      deviceId: params.deviceId ?? null,
      status: "queued",
    })
    .returning();

  if (!inserted) throw new Error("Failed to insert job");

  // WebSocket push: 특정 기기 지정이면 그 기기에만, 없으면 전체 연결 기기에 push
  let pushed = false;
  if (params.deviceId) {
    pushed = pushJobToDevice(params.deviceId, inserted);
    if (pushed) {
      await db.update(smsSendJobsTable)
        .set({ status: "pushed", dispatchedAt: new Date() })
        .where(eq(smsSendJobsTable.id, inserted.id));
    }
  } else {
    const count = triggerPollAll();
    pushed = count > 0;
  }

  logger.info({ jobId: inserted.id, recipient: params.recipient.slice(0, 7) + "***", pushed }, "SMS job queued");
  return { status: "accepted", jobId: inserted.id };
}

// ---------------------------------------------------------------------------
// POST /v1/admin/sms/queue — 관리자 발송 작업 등록 (API key 인증)
// ---------------------------------------------------------------------------
router.post(
  "/v1/admin/sms/queue",
  requireApiKey("sms"),
  async (req: ApiKeyRequest, res) => {
    const parsed = z
      .object({
        recipient: z.string().min(9).max(20),
        message: z.string().min(1).max(2000),
        request_id: z.string().max(100).optional(),
        send_at: z.string().optional(),
        priority: z.enum(["high", "normal", "low"]).optional(),
        fallback_sms: z.string().optional(),
        device_id: z.string().uuid().optional(),
      })
      .safeParse(req.body);

    if (!parsed.success) {
      res.status(400).json({ error: "Invalid payload", details: parsed.error.flatten() });
      return;
    }

    const result = await queueJob({
      recipient: parsed.data.recipient,
      message: parsed.data.message,
      requestId: parsed.data.request_id,
      sendAt: parsed.data.send_at,
      priority: parsed.data.priority,
      fallbackSms: parsed.data.fallback_sms,
      source: "admin_queue",
      deviceId: parsed.data.device_id,
    });

    res.status(result.existing ? 200 : 201).json({
      status: result.status,
      job_id: result.jobId,
    });
  },
);

// ---------------------------------------------------------------------------
// POST /v1/admin/sms/webhook — 외부 시스템 webhook 발송 요청
//
// curl 예시:
//   curl -X POST https://api.verify.me.kr/v1/admin/sms/webhook \
//     -H "X-API-Key: YOUR_KEY" \
//     -H "Content-Type: application/json" \
//     -d '{"recipient":"01012345678","message":"알림 테스트","request_id":"NAS-20260714-001"}'
// ---------------------------------------------------------------------------
router.post(
  "/v1/admin/sms/webhook",
  requireApiKey("sms"),
  async (req: ApiKeyRequest, res) => {
    const parsed = z
      .object({
        recipient: z.string().min(9).max(20),
        message: z.string().min(1).max(2000),
        request_id: z.string().max(100).optional(),
        send_at: z.string().optional(),
        priority: z.enum(["high", "normal", "low"]).optional(),
        fallback_sms: z.string().optional(),
        source: z.string().max(50).optional(),
        device_id: z.string().uuid().optional(),
      })
      .safeParse(req.body);

    if (!parsed.success) {
      res.status(400).json({ error: "Invalid payload", details: parsed.error.flatten() });
      return;
    }

    const result = await queueJob({
      recipient: parsed.data.recipient,
      message: parsed.data.message,
      requestId: parsed.data.request_id,
      sendAt: parsed.data.send_at,
      priority: parsed.data.priority,
      fallbackSms: parsed.data.fallback_sms,
      source: parsed.data.source ?? "webhook",
      deviceId: parsed.data.device_id,
    });

    res.status(result.existing ? 200 : 201).json({
      status: result.status,   // "accepted" | "duplicate"
      queued: result.status === "accepted",
      job_id: result.jobId,
    });
  },
);

// ---------------------------------------------------------------------------
// POST /v1/device/push-trigger — 특정 기기에 즉시 poll 신호
// ---------------------------------------------------------------------------
router.post(
  "/v1/device/push-trigger",
  requireApiKey("sms"),
  async (req: ApiKeyRequest, res) => {
    const parsed = z
      .object({ device_id: z.string().uuid().optional() })
      .safeParse(req.body);

    if (!parsed.success) {
      res.status(400).json({ error: "Invalid payload" });
      return;
    }

    if (parsed.data.device_id) {
      const triggered = triggerPollForDevice(parsed.data.device_id);
      res.json({ ok: true, triggered, device_id: parsed.data.device_id });
    } else {
      const count = triggerPollAll();
      res.json({ ok: true, triggered_count: count });
    }
  },
);

// ---------------------------------------------------------------------------
// GET /v1/admin/sms/jobs — job 목록 (관리자)
// ---------------------------------------------------------------------------
router.get(
  "/v1/admin/sms/jobs",
  requireApiKey("sms"),
  async (req: ApiKeyRequest, res) => {
    const limit = Math.min(Number(req.query["limit"] ?? 50), 200);
    const statusFilter = req.query["status"] as string | undefined;

    const jobs = await db
      .select({
        id: smsSendJobsTable.id,
        recipient: smsSendJobsTable.recipient,
        status: smsSendJobsTable.status,
        sendType: smsSendJobsTable.sendType,
        priority: smsSendJobsTable.priority,
        source: smsSendJobsTable.source,
        retryCount: smsSendJobsTable.retryCount,
        createdAt: smsSendJobsTable.createdAt,
        sentAt: smsSendJobsTable.sentAt,
        errorMessage: smsSendJobsTable.errorMessage,
        requestId: smsSendJobsTable.requestId,
      })
      .from(smsSendJobsTable)
      .where(statusFilter ? eq(smsSendJobsTable.status, statusFilter) : undefined)
      .orderBy(desc(smsSendJobsTable.createdAt))
      .limit(limit);

    res.json({ jobs });
  },
);

// ---------------------------------------------------------------------------
// GET /v1/admin/sms/ws-devices — WebSocket 연결 중인 기기 목록
// ---------------------------------------------------------------------------
router.get(
  "/v1/admin/sms/ws-devices",
  requireApiKey("sms"),
  async (_req: ApiKeyRequest, res) => {
    const devices = getConnectedDevices();
    res.json({ connected: devices.length, devices });
  },
);

// ---------------------------------------------------------------------------
// 내부 세션 인증 엔드포인트 (daniel@dotname.co.kr 전용 대시보드 테스트용)
// ---------------------------------------------------------------------------

const TEST_EMAIL = "daniel@dotname.co.kr";

function requireTestUser(req: AuthRequest, res: any, next: any) {
  if (req.userEmail !== TEST_EMAIL) {
    res.status(403).json({ error: "Forbidden" });
    return;
  }
  next();
}

// POST /v1/internal/sms/queue — 대시보드에서 직접 발송 테스트
router.post(
  "/v1/internal/sms/queue",
  requireJwt,
  requireTestUser,
  async (req: AuthRequest, res) => {
    const parsed = z.object({
      recipient: z.string().min(9).max(20),
      message: z.string().min(1).max(2000),
      send_at: z.string().optional(),
      priority: z.enum(["high", "normal", "low"]).optional(),
      device_id: z.string().uuid().optional(),
    }).safeParse(req.body);

    if (!parsed.success) {
      res.status(400).json({ error: "Invalid payload", details: parsed.error.flatten() });
      return;
    }

    const result = await queueJob({
      recipient: parsed.data.recipient,
      message: parsed.data.message,
      sendAt: parsed.data.send_at,
      priority: parsed.data.priority,
      source: "dashboard_test",
      deviceId: parsed.data.device_id,
    });

    res.status(result.existing ? 200 : 201).json({
      status: result.status,
      job_id: result.jobId,
    });
  },
);

// GET /v1/internal/sms/status — 최근 job 목록 + 연결 기기
router.get(
  "/v1/internal/sms/status",
  requireJwt,
  requireTestUser,
  async (_req: AuthRequest, res) => {
    const jobs = await db
      .select({
        id: smsSendJobsTable.id,
        recipient: smsSendJobsTable.recipient,
        message: smsSendJobsTable.message,
        status: smsSendJobsTable.status,
        sendType: smsSendJobsTable.sendType,
        priority: smsSendJobsTable.priority,
        source: smsSendJobsTable.source,
        retryCount: smsSendJobsTable.retryCount,
        createdAt: smsSendJobsTable.createdAt,
        sentAt: smsSendJobsTable.sentAt,
        errorMessage: smsSendJobsTable.errorMessage,
      })
      .from(smsSendJobsTable)
      .where(eq(smsSendJobsTable.source, "dashboard_test"))
      .orderBy(desc(smsSendJobsTable.createdAt))
      .limit(30);

    const devices = getConnectedDevices();

    res.json({ jobs, devices, connected: devices.length });
  },
);

export default router;
