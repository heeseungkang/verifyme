import { pgTable, text, integer, real } from "drizzle-orm/pg-core";

export const billingPlansTable = pgTable("billing_plans", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  monthlyFeeUsd: real("monthly_fee_usd").notNull(),
  includedRequests: integer("included_requests").notNull(),
  overageRateKrw: integer("overage_rate_krw").notNull(),
  description: text("description"),
});

export type BillingPlan = typeof billingPlansTable.$inferSelect;
export type InsertBillingPlan = typeof billingPlansTable.$inferInsert;
