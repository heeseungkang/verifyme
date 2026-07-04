import { pgTable, text, timestamp, uuid, index } from "drizzle-orm/pg-core";
import { usersTable } from "./users";
import { apiKeysTable } from "./api_keys";

export const verificationSessionsTable = pgTable(
  "verification_sessions",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: uuid("user_id")
      .notNull()
      .references(() => usersTable.id, { onDelete: "cascade" }),
    apiKeyId: uuid("api_key_id").references(() => apiKeysTable.id, {
      onDelete: "set null",
    }),
    method: text("method").$type<"carrier" | "sms" | "email" | "id-card" | "driver-license" | "naver" | "kakao" | "naver_idverify">().notNull(),
    status: text("status")
      .$type<"pending" | "awaiting_otp" | "verified" | "failed" | "expired">()
      .notNull()
      .default("pending"),
    phone: text("phone").notNull(),
    metadata: text("metadata"),
    createdAt: timestamp("created_at").notNull().defaultNow(),
    expiresAt: timestamp("expires_at").notNull(),
    verifiedAt: timestamp("verified_at"),

    // Identity info — populated at request time, exposed only on success
    verifiedName: text("verified_name"),
    verifiedCarrier: text("verified_carrier"),
    verifiedBirthdate: text("verified_birthdate"),
    verifiedGender: text("verified_gender").$type<"male" | "female" | "unknown">(),

    // Post-verification routing
    redirectUrl: text("redirect_url"),
    webhookUrl: text("webhook_url"),
  },
  (table) => [
    index("vs_user_created_idx").on(table.userId, table.createdAt),
    index("vs_user_method_idx").on(table.userId, table.method),
    index("vs_user_status_idx").on(table.userId, table.status),
    index("vs_status_expires_idx").on(table.status, table.expiresAt),
  ],
);

export type VerificationSession = typeof verificationSessionsTable.$inferSelect;
export type InsertVerificationSession = typeof verificationSessionsTable.$inferInsert;
