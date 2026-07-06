import { pgTable, text, timestamp, uuid } from "drizzle-orm/pg-core";
import { usersTable } from "./users";
import { apiKeysTable } from "./api_keys";

export const usageLogsTable = pgTable("usage_logs", {
  id: uuid("id").primaryKey().defaultRandom(),
  userId: uuid("user_id")
    .notNull()
    .references(() => usersTable.id, { onDelete: "cascade" }),
  apiKeyId: uuid("api_key_id").references(() => apiKeysTable.id, {
    onDelete: "set null",
  }),
  method: text("method").$type<"carrier" | "sms" | "email" | "id-card" | "driver-license" | "danal">().notNull(),
  status: text("status").$type<"success" | "failed">().notNull().default("success"),
  createdAt: timestamp("created_at").notNull().defaultNow(),
});

export type UsageLog = typeof usageLogsTable.$inferSelect;
export type InsertUsageLog = typeof usageLogsTable.$inferInsert;
