import { db, verificationSessionsTable } from "@workspace/db";
import { and, eq, lt } from "drizzle-orm";
import { logger } from "./logger";

const CLEANUP_INTERVAL_MS = 5 * 60 * 1000; // 5분

export async function expireStaleSessions(): Promise<void> {
  try {
    const now = new Date();
    const result = await db
      .update(verificationSessionsTable)
      .set({ status: "expired" })
      .where(
        and(
          eq(verificationSessionsTable.status, "pending"),
          lt(verificationSessionsTable.expiresAt, now),
        ),
      )
      .returning({ id: verificationSessionsTable.id });

    if (result.length > 0) {
      logger.info({ count: result.length }, "만료된 인증 세션 정리 완료");
    }
  } catch (err) {
    logger.error({ err }, "인증 세션 만료 처리 중 오류 발생");
  }
}

export function startSessionCleanupScheduler(): void {
  expireStaleSessions();

  const timer = setInterval(expireStaleSessions, CLEANUP_INTERVAL_MS);
  timer.unref();

  logger.info(
    { intervalMs: CLEANUP_INTERVAL_MS },
    "인증 세션 만료 정리 스케줄러 시작",
  );
}
