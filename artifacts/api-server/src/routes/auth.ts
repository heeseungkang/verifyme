import { Router } from "express";
import bcrypt from "bcryptjs";
import crypto from "crypto";
import { db, usersTable, passwordResetTokensTable } from "@workspace/db";
import { eq, and, sql } from "drizzle-orm";
import { signToken } from "../lib/jwt";
import { requireJwt, type AuthRequest } from "../middlewares/requireJwt";
import { SignupBody, LoginBody } from "@workspace/api-zod";
import { sendPasswordResetEmail } from "../lib/email";
import { logger } from "../lib/logger";
import { z } from "zod";

const router = Router();

const RESET_TOKEN_TTL_MS = 30 * 60 * 1000; // 30분

function userToDto(user: typeof usersTable.$inferSelect) {
  return {
    id: user.id,
    email: user.email,
    name: user.name,
    company: user.company,
    plan: user.planId,
    isAdmin: user.isAdmin ?? false,
    createdAt: user.createdAt.toISOString(),
    birthDate: user.birthDate,
    phone: user.phone,
    gender: user.gender as "male" | "female" | null,
    naverLinked: !!user.naverId,
    naverProfile: user.naverId
      ? {
          nickname: user.naverNickname,
          gender: user.naverGender,
          birthday: user.naverBirthday,
          birthyear: user.naverBirthyear,
          mobile: user.naverMobile,
          profileImage: user.naverProfileImage,
        }
      : null,
  };
}

router.post("/auth/signup", async (req, res) => {
  const parsed = SignupBody.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: "Invalid request body" });
  }
  const { email, password, name, company, birthDate, phone, gender } = parsed.data;

  const [existing] = await db
    .select({ id: usersTable.id })
    .from(usersTable)
    .where(eq(usersTable.email, email.toLowerCase()));

  if (existing) {
    return res.status(409).json({ error: "Email already in use" });
  }

  const passwordHash = await bcrypt.hash(password, 12);

  const [user] = await db
    .insert(usersTable)
    .values({
      email: email.toLowerCase(),
      passwordHash,
      name,
      company,
      planId: "starter",
      birthDate,
      phone,
      gender,
    })
    .returning();

  const token = signToken({ userId: user.id, email: user.email, tokenVersion: user.tokenVersion ?? 0 });
  return res.status(201).json({ token, user: userToDto(user) });
});

router.post("/auth/login", async (req, res) => {
  const parsed = LoginBody.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: "Invalid request body" });
  }
  const { email, password } = parsed.data;

  const [user] = await db
    .select()
    .from(usersTable)
    .where(eq(usersTable.email, email.toLowerCase()));

  if (!user) {
    return res.status(401).json({ error: "Invalid email or password" });
  }

  // 네이버 등 소셜 로그인으로만 가입한 계정은 비밀번호가 없다.
  if (!user.passwordHash) {
    return res.status(401).json({
      error: "이 계정은 네이버 로그인으로 가입되었습니다. 네이버로 로그인해 주세요.",
    });
  }

  const valid = await bcrypt.compare(password, user.passwordHash);
  if (!valid) {
    return res.status(401).json({ error: "Invalid email or password" });
  }

  const token = signToken({ userId: user.id, email: user.email, tokenVersion: user.tokenVersion ?? 0 });
  return res.status(200).json({ token, user: userToDto(user) });
});

router.get("/auth/me", requireJwt, async (req: AuthRequest, res) => {
  const [user] = await db
    .select()
    .from(usersTable)
    .where(eq(usersTable.id, req.userId!));

  if (!user) {
    return res.status(404).json({ error: "User not found" });
  }

  return res.status(200).json(userToDto(user));
});

// ---------------------------------------------------------------------------
// POST /auth/forgot-password
// 이메일 존재 여부와 무관하게 항상 200 반환 (이메일 열거 방지)
// ---------------------------------------------------------------------------
router.post("/auth/forgot-password", async (req, res) => {
  const parsed = z.object({ email: z.string().email() }).safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: "올바른 이메일을 입력해 주세요." });
  }

  const email = parsed.data.email.toLowerCase();

  // 응답 전에 fire-and-forget 시작 (계정 존재 여부 노출 방지 — 항상 200 반환)
  void (async () => {
    const [user] = await db
      .select({ id: usersTable.id, email: usersTable.email, name: usersTable.name })
      .from(usersTable)
      .where(eq(usersTable.email, email));

    if (!user) {
      logger.info({ email }, "forgot-password: 존재하지 않는 이메일");
      return;
    }

    // 기존 미사용 토큰 무효화
    await db
      .update(passwordResetTokensTable)
      .set({ usedAt: new Date() })
      .where(
        and(
          eq(passwordResetTokensTable.userId, user.id),
          sql`${passwordResetTokensTable.usedAt} IS NULL`,
        ),
      );

    // 새 토큰 생성 (32바이트 랜덤, SHA-256 해시만 저장)
    const rawToken = crypto.randomBytes(32).toString("hex");
    const tokenHash = crypto.createHash("sha256").update(rawToken).digest("hex");
    const expiresAt = new Date(Date.now() + RESET_TOKEN_TTL_MS);

    await db.insert(passwordResetTokensTable).values({
      userId: user.id,
      tokenHash,
      expiresAt,
    });

    await sendPasswordResetEmail({
      toEmail: user.email,
      toName: user.name,
      resetToken: rawToken,
    });
  })();

  // 항상 200 반환 (계정 존재 여부 노출 방지)
  return res.status(200).json({ message: "이메일을 확인해 주세요." });
});

// ---------------------------------------------------------------------------
// POST /auth/reset-password
// ---------------------------------------------------------------------------
router.post("/auth/reset-password", async (req, res) => {
  const parsed = z
    .object({
      token: z.string().min(1),
      password: z.string().min(8, { message: "비밀번호는 8자 이상이어야 합니다." }),
    })
    .safeParse(req.body);

  if (!parsed.success) {
    return res.status(400).json({ error: parsed.error.issues[0]?.message ?? "Invalid request" });
  }

  const { token, password } = parsed.data;
  const tokenHash = crypto.createHash("sha256").update(token).digest("hex");

  const [record] = await db
    .select()
    .from(passwordResetTokensTable)
    .where(
      and(
        eq(passwordResetTokensTable.tokenHash, tokenHash),
        sql`${passwordResetTokensTable.usedAt} IS NULL`,
        sql`${passwordResetTokensTable.expiresAt} > NOW()`,
      ),
    )
    .limit(1);

  if (!record) {
    return res.status(400).json({ error: "링크가 만료되었거나 이미 사용된 링크입니다. 비밀번호 찾기를 다시 시도해 주세요." });
  }

  const passwordHash = await bcrypt.hash(password, 12);

  // 토큰 사용 처리 + 비밀번호 변경 (순서 보장)
  await db
    .update(passwordResetTokensTable)
    .set({ usedAt: new Date() })
    .where(eq(passwordResetTokensTable.id, record.id));

  // Increment tokenVersion to invalidate all previously issued JWTs.
  // Any session token signed before this point will fail the requireJwt
  // freshness check, forcing the attacker to re-authenticate.
  await db
    .update(usersTable)
    .set({ passwordHash, tokenVersion: sql`${usersTable.tokenVersion} + 1` })
    .where(eq(usersTable.id, record.userId));

  logger.info({ userId: record.userId }, "Password reset successful — all prior sessions invalidated");
  return res.status(200).json({ message: "비밀번호가 성공적으로 변경되었습니다." });
});

export default router;
