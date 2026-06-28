import { pgTable, text, timestamp, uuid, boolean, integer, index } from "drizzle-orm/pg-core";

/**
 * 운영 SMS 전달 경로(webhook)에 대한 주기적 헬스체크(probe) 결과.
 *
 * 스케줄러(`sms-probe-scheduler`)가 일정 주기로 운영 webhook에 서명 요청을 보내
 * 200/401 동작을 확인하고, 그 결과를 여기에 기록한다. admin 콘솔의 SMS Receiver
 * 페이지가 가장 최근 행을 읽어 "마지막 점검 상태/시각"을 표시한다.
 *
 * ok=false 로 전환되는 순간 운영자에게 알림 메일이 발송된다(다시 ok로 복구되면
 * 복구 메일도 발송). 행은 무한히 쌓이지 않도록 스케줄러가 오래된 행을 정리한다.
 */
export const smsProbeResultsTable = pgTable(
  "sms_probe_results",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    ok: boolean("ok").notNull(),
    detail: text("detail").notNull(),
    latencyMs: integer("latency_ms"),
    checkedAt: timestamp("checked_at").notNull().defaultNow(),
  },
  (table) => [index("sms_probe_results_checked_idx").on(table.checkedAt)],
);

export type SmsProbeResult = typeof smsProbeResultsTable.$inferSelect;
export type InsertSmsProbeResult = typeof smsProbeResultsTable.$inferInsert;
