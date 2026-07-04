import { pgTable, text, timestamp, uuid, boolean } from "drizzle-orm/pg-core";

export const usersTable = pgTable("users", {
  id: uuid("id").primaryKey().defaultRandom(),
  email: text("email").notNull().unique(),
  // 소셜 로그인(네이버 등)으로 가입한 계정은 비밀번호가 없을 수 있다.
  passwordHash: text("password_hash"),
  name: text("name").notNull(),
  company: text("company").notNull(),
  planId: text("plan_id").notNull().default("starter"),
  isAdmin: boolean("is_admin").notNull().default(false),
  // 네이버 로그인으로 가입/연동된 경우 네이버 회원번호(response.id) 저장
  naverId: text("naver_id").unique(),
  createdAt: timestamp("created_at").notNull().defaultNow(),
});

export type User = typeof usersTable.$inferSelect;
export type InsertUser = typeof usersTable.$inferInsert;
