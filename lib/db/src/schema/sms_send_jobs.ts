import { pgTable, text, timestamp, uuid, integer, index } from "drizzle-orm/pg-core";
import { smsDevicesTable } from "./sms_devices";

/**
 * RCS/SMS 발송 작업 큐.
 *
 * 외부 시스템(NAS, PHP 서버 등)이 webhook/queue API로 발송 요청을 등록하면
 * 이 테이블에 job이 쌓인다. Android 앱이 poll 또는 WebSocket push로 job을
 * 가져가 삼성 메시지 앱(채팅+)을 자동화해 발송하고 결과를 보고한다.
 *
 * 상태 머신:
 *   queued → pushed → claimed → sending → submitted → confirmed → sent
 *                                                    ↘ failed
 *                                       ↘ retry_wait (→ queued)
 *
 * claim_expires_at: claimed 상태에서 앱이 죽어도 일정 시간 후 재할당 가능하게 함.
 * request_id: 외부 시스템이 idempotency key로 사용. 같은 request_id 중복 등록 방지.
 */
export const smsSendJobsTable = pgTable(
  "sms_send_jobs",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    deviceId: uuid("device_id").references(() => smsDevicesTable.id),

    recipient: text("recipient").notNull(),
    message: text("message").notNull(),

    /** 외부 시스템의 idempotency key. 중복 방지. */
    requestId: text("request_id").unique(),

    /** queued | pushed | claimed | sending | submitted | confirmed | sent | failed | retry_wait | cancelled */
    status: text("status").notNull().default("queued"),

    /** rcs | sms | unknown — 실제 발송 후 앱이 판단해 보고 */
    sendType: text("send_type"),

    /** high | normal | low */
    priority: text("priority").notNull().default("normal"),

    /** null = 즉시, 미래 시각 = 예약 발송 */
    sendAt: timestamp("send_at"),

    /** 실패 시 SMS로 폴백할지 여부 */
    fallbackSms: text("fallback_sms"),

    /** 발송 요청 출처 (nas, webhook, admin, api 등) */
    source: text("source"),

    /** job을 claim한 기기 UUID */
    claimedByDeviceId: text("claimed_by_device_id"),
    /** claim 만료 시각 — 이후 다른 기기가 재할당 가능 */
    claimExpiresAt: timestamp("claim_expires_at"),

    /** 재시도 횟수 */
    retryCount: integer("retry_count").notNull().default(0),
    /** 최대 재시도 횟수 (초과 시 failed) */
    maxRetries: integer("max_retries").notNull().default(3),

    /** 실패 사유 */
    errorMessage: text("error_message"),

    createdAt: timestamp("created_at").notNull().defaultNow(),
    updatedAt: timestamp("updated_at").notNull().defaultNow(),
    dispatchedAt: timestamp("dispatched_at"),
    claimedAt: timestamp("claimed_at"),
    sentAt: timestamp("sent_at"),
    failedAt: timestamp("failed_at"),
  },
  (table) => [
    index("sms_send_jobs_status_idx").on(table.status),
    index("sms_send_jobs_device_idx").on(table.deviceId),
    index("sms_send_jobs_created_idx").on(table.createdAt),
    index("sms_send_jobs_send_at_idx").on(table.sendAt),
  ],
);

export type SmsSendJob = typeof smsSendJobsTable.$inferSelect;
export type InsertSmsSendJob = typeof smsSendJobsTable.$inferInsert;
