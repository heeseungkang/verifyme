import { pgTable, text, timestamp, uuid } from "drizzle-orm/pg-core";
import { usersTable } from "./users";
import { apiKeysTable } from "./api_keys";

export const verificationSessionsTable = pgTable("verification_sessions", {
  id: uuid("id").primaryKey().defaultRandom(),
  userId: uuid("user_id")
    .notNull()
    .references(() => usersTable.id, { onDelete: "cascade" }),
  apiKeyId: uuid("api_key_id").references(() => apiKeysTable.id, {
    onDelete: "set null",
  }),
  method: text("method").$type<"carrier" | "sms" | "email">().notNull(),
  status: text("status")
    .$type<"pending" | "awaiting_otp" | "verified" | "failed" | "expired">()
    .notNull()
    .default("pending"),
  phone: text("phone").notNull(),
  metadata: text("metadata"),
  createdAt: timestamp("created_at").notNull().defaultNow(),
  expiresAt: timestamp("expires_at").notNull(),
  verifiedAt: timestamp("verified_at"),
});

export type VerificationSession = typeof verificationSessionsTable.$inferSelect;
export type InsertVerificationSession = typeof verificationSessionsTable.$inferInsert;
