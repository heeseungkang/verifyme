import { pgTable, text, timestamp, uuid, boolean, integer } from "drizzle-orm/pg-core";

export const usersTable = pgTable("users", {
  id: uuid("id").primaryKey().defaultRandom(),
  email: text("email").notNull().unique(),
  // 소셜 로그인(네이버 등)으로 가입한 계정은 비밀번호가 없을 수 있다.
  passwordHash: text("password_hash"),
  name: text("name").notNull(),
  company: text("company").notNull(),
  planId: text("plan_id").notNull().default("starter"),
  isAdmin: boolean("is_admin").notNull().default(false),
  // 회원가입 시 직접 입력받는 프로필 정보 (기존 계정은 마이그레이션 이전 데이터라 null일 수 있음)
  birthDate: text("birth_date"), // YYYY-MM-DD
  phone: text("phone"),
  gender: text("gender"), // "male" | "female"
  // 네이버 로그인으로 가입/연동된 경우 네이버 회원번호(response.id) 저장
  naverId: text("naver_id").unique(),
  // 네이버 로그인 프로필 정보 (네이버 개발자센터 API 설정 심사용 — 로그인/재로그인 시마다 최신값으로 갱신)
  naverNickname: text("naver_nickname"),
  naverGender: text("naver_gender"),
  naverBirthday: text("naver_birthday"),
  naverBirthyear: text("naver_birthyear"),
  naverMobile: text("naver_mobile"),
  naverProfileImage: text("naver_profile_image"),
  // 카카오 로그인으로 가입/연동된 경우 카카오 회원번호(id) 저장
  kakaoId: text("kakao_id").unique(),
  // 카카오 로그인 프로필 정보 (동의항목 설정에 따라 값이 없을 수 있음 — 로그인/재로그인 시마다 최신값으로 갱신)
  kakaoNickname: text("kakao_nickname"),
  kakaoGender: text("kakao_gender"),
  kakaoBirthday: text("kakao_birthday"),
  kakaoBirthyear: text("kakao_birthyear"),
  kakaoMobile: text("kakao_mobile"),
  kakaoProfileImage: text("kakao_profile_image"),
  // Incremented on password reset to invalidate all previously issued JWTs.
  // requireJwt checks that the token's tokenVersion matches this field.
  tokenVersion: integer("token_version").notNull().default(0),
  createdAt: timestamp("created_at").notNull().defaultNow(),
});

export type User = typeof usersTable.$inferSelect;
export type InsertUser = typeof usersTable.$inferInsert;
