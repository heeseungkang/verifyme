/**
 * 운영 SMS 전달 경로 헬스체크 스케줄러.
 *
 * 일정 주기(기본 5분)로 운영 webhook을 프로브하고 결과를 sms_probe_results
 * 테이블에 기록한다. 상태가 정상→실패로 "전환"되는 순간 운영자에게 알림 메일을
 * 보내고, 다시 실패→정상으로 복구되면 복구 메일을 보낸다. (매 주기마다 메일을
 * 보내 스팸이 되지 않도록 전환 시에만 발송한다.)
 *
 * 자격증명(PROD_DEVICE_ID/PROD_DEVICE_SECRET)이 없으면 프로브를 건너뛰고
 * 아무것도 기록하지 않는다 → 개발 환경에서 운영을 두드려 잘못된 알림을 보내지
 * 않는다. 운영에서만 동작하도록 NODE_ENV=production 또는 SMS_PROBE_ENABLED=1
 * 일 때만 스케줄러를 가동한다.
 */
import { db, smsProbeResultsTable } from "@workspace/db";
import { desc, lt } from "drizzle-orm";
import { logger } from "./logger";
import { runSmsForwardingProbe } from "./sms-probe";
import { sendSmsProbeAlert } from "./email";

const PROBE_INTERVAL_MS = Number(process.env["SMS_PROBE_INTERVAL_MS"] ?? 5 * 60 * 1000);
const RETENTION_MS = 7 * 24 * 60 * 60 * 1000; // 7일치 결과만 보관

/** 직전 프로브의 ok 상태 (전환 감지용). null = 아직 결과 없음 */
let lastOk: boolean | null = null;

/**
 * 테스트 전용: 전환 감지용 baseline(lastOk)을 강제로 설정한다.
 *
 * runProbeOnce는 lastOk===null일 때만 DB에서 마지막 상태를 읽어오므로, 회귀
 * 테스트가 DB에 남은 과거 행에 흔들리지 않도록 시작 baseline을 명시적으로
 * 고정할 때 사용한다. (운영 코드 경로에서는 호출되지 않는다.)
 */
export function __setProbeAlertBaselineForTest(value: boolean | null): void {
  lastOk = value;
}

/** runProbeOnce에 주입 가능한 의존성 (테스트에서 알림 발송을 가로채기 위함). */
export interface RunProbeOnceDeps {
  /** 상태 전환 시 호출할 알림 발송 함수. 미지정 시 실제 메일 발송을 사용한다. */
  sendAlert?: typeof sendSmsProbeAlert;
}

async function pruneOldResults(): Promise<void> {
  try {
    await db
      .delete(smsProbeResultsTable)
      .where(lt(smsProbeResultsTable.checkedAt, new Date(Date.now() - RETENTION_MS)));
  } catch (err) {
    logger.warn({ err }, "SMS 프로브 결과 정리 실패");
  }
}

export async function runProbeOnce(deps: RunProbeOnceDeps = {}): Promise<void> {
  const sendAlert = deps.sendAlert ?? sendSmsProbeAlert;
  const result = await runSmsForwardingProbe();

  // 자격증명 미설정이면 기록도 알림도 하지 않는다 (개발 환경 보호).
  if (!result.configured) {
    logger.debug("SMS 프로브 미설정 — 건너뜀");
    return;
  }

  // 이전 결과를 모를 때(서버 재시작 직후)는 DB에서 마지막 상태를 가져온다.
  if (lastOk === null) {
    try {
      const [prev] = await db
        .select({ ok: smsProbeResultsTable.ok })
        .from(smsProbeResultsTable)
        .orderBy(desc(smsProbeResultsTable.checkedAt))
        .limit(1);
      if (prev) lastOk = prev.ok;
    } catch {
      /* 무시 — 알림 전환 판정만 영향 */
    }
  }

  const checkedAt = new Date();
  try {
    await db.insert(smsProbeResultsTable).values({
      ok: result.ok,
      detail: result.detail,
      latencyMs: result.latencyMs ?? null,
      checkedAt,
    });
  } catch (err) {
    logger.error({ err }, "SMS 프로브 결과 기록 실패");
  }

  if (result.ok) {
    logger.info({ latencyMs: result.latencyMs }, "SMS 전달 프로브 정상");
  } else {
    logger.error({ detail: result.detail }, "SMS 전달 프로브 실패");
  }

  // 상태 전환 시에만 메일 발송 (정상→실패: 경보, 실패→정상: 복구)
  const transitionedToFail = result.ok === false && lastOk !== false;
  const transitionedToOk = result.ok === true && lastOk === false;

  if (transitionedToFail || transitionedToOk) {
    let delivered = false;
    try {
      delivered = await sendAlert({
        ok: result.ok,
        detail: result.detail,
        checkedAt,
      });
    } catch (err) {
      logger.error({ err }, "SMS 프로브 알림 메일 발송 실패 — 다음 주기에 재시도합니다");
    }

    if (!delivered) {
      // 발송 실패(false 반환 또는 예외): baseline을 전진하지 않아 다음 주기에
      // "전환"으로 재감지해 알림을 다시 시도한다. 이렇게 하지 않으면 최초 장애
      // 감지 메일이 Resend 일시 장애로 유실될 때 두 번째 주기부터는 전환이
      // 아닌 것으로 보여 알림이 영영 발송되지 않는다.
      // ※ 미설정(ALERT_EMAIL/RESEND_API_KEY 없음)도 false를 반환하지만, 그 경우
      //   서버 시작 시 경고를 이미 출력했으므로 여기서는 재시도를 포기하지 않는다.
      //   설정이 갖춰지면 다음 주기에 바로 발송된다.
      await pruneOldResults();
      return;
    }
  }

  lastOk = result.ok;

  await pruneOldResults();
}

export function startSmsProbeScheduler(): void {
  const enabled =
    process.env["NODE_ENV"] === "production" || process.env["SMS_PROBE_ENABLED"] === "1";

  if (!enabled) {
    logger.info(
      "SMS 전달 프로브 스케줄러 비활성 (NODE_ENV!=production 이며 SMS_PROBE_ENABLED!=1)",
    );
    return;
  }

  // Alert-delivery sanity check — fail loudly so a misconfigured deploy is
  // immediately visible in the server log rather than silently no-alerting.
  const missingAlertConfig: string[] = [];
  if (!process.env["ALERT_EMAIL"]) missingAlertConfig.push("ALERT_EMAIL");
  if (!process.env["RESEND_API_KEY"]) missingAlertConfig.push("RESEND_API_KEY");
  if (missingAlertConfig.length > 0) {
    logger.error(
      { missing: missingAlertConfig },
      "⚠ SMS 프로브 스케줄러 활성화됐으나 알림 전달 불가 — " +
        `${missingAlertConfig.join(", ")} 환경변수 미설정. ` +
        "장애 발생 시 운영자에게 알림이 도달하지 않습니다. 즉시 설정하세요.",
    );
  }

  void runProbeOnce().catch((err) => logger.error({ err }, "초기 SMS 프로브 실행 오류"));

  const timer = setInterval(() => {
    void runProbeOnce().catch((err) => logger.error({ err }, "SMS 프로브 실행 오류"));
  }, PROBE_INTERVAL_MS);
  timer.unref();

  logger.info({ intervalMs: PROBE_INTERVAL_MS }, "SMS 전달 프로브 스케줄러 시작");
}
