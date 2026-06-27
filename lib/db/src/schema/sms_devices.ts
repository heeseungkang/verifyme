import { pgTable, text, timestamp, uuid, index } from "drizzle-orm/pg-core";

/**
 * 등록된 SMS 수신 기기별 자격증명.
 *
 * 과거에는 모든 APK에 전역 SMS_WEBHOOK_SECRET 하나가 박혀 있었고, 그 APK가
 * 누구나 다운로드 가능했다. → 시크릿이 추출되면 웹훅 위조가 가능했다.
 * 이제는 기기마다 고유한 secret을 서버에서 발급/저장하고, APK 바이너리에는
 * 어떤 시크릿도 굽지 않는다. 운영자가 발급된 secret을 해당 기기 앱에 1회
 * 입력한다. 기기를 revoke하면 그 secret으로 온 웹훅은 즉시 거부된다.
 */
export const smsDevicesTable = pgTable(
  "sms_devices",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    label: text("label").notNull(),
    secret: text("secret").notNull(),
    createdAt: timestamp("created_at").notNull().defaultNow(),
    revokedAt: timestamp("revoked_at"),
    lastUsedAt: timestamp("last_used_at"),
  },
  (table) => [index("sms_devices_revoked_idx").on(table.revokedAt)],
);

export type SmsDevice = typeof smsDevicesTable.$inferSelect;
export type InsertSmsDevice = typeof smsDevicesTable.$inferInsert;
