/**
 * SMS 전달 무결성 검증 하니스 (repeatable check)
 *
 * 이 스크립트는 "설정 누락으로 SMS가 조용히 버려지는" 회귀를 막기 위한
 * 반복 실행 가능한 점검이다. 다음을 보장한다.
 *
 *  1. APK 빌드 산출물(classes.dex)에 `__WEBHOOK_*__` 플레이스홀더가 남아있지
 *     않다 (= URL 주입이 실제로 일어났다).
 *  2. 주입된 webhook URL 문자열이 dex에 실제로 존재한다.
 *  3. 기기별 secret으로 서명한 페이로드는 webhook 라우트에서 200을 받고,
 *     잘못된 서명은 401로 거부된다 (= 서명+검증 경로가 끝까지 동작한다).
 *  4. OTP 왕복 전체: 세션 생성 → 일치하는 OTP·발신번호가 담긴 webhook POST
 *     → 세션 status가 "verified"로 전환됨을 확인한다.
 *  5. 다중 기기·세션 격리 (실제 운영에서 기기를 여러 대 관리할 때의 회귀 방지):
 *     - 기기 2대 등록 후 1대를 revoke → 활성 기기가 남아있어도 revoke된 기기의
 *       서명은 (X-Device-Id 유무와 무관하게) 거부된다.
 *     - X-Device-Id 헤더 없이 보낸 webhook이 fallback 전체 순회로 활성 기기와
 *       올바르게 매칭된다.
 *     - 발신번호가 다른 pending 세션 2건이 있을 때, 한쪽 번호로 온 OTP가
 *       오직 해당 세션만 verified로 바꾸고 다른 세션은 pending으로 남긴다.
 *  6. 동시성(병렬) 레이스 — 실제 운영의 webhook 중복 전달/재시도를 모사한다.
 *     - 동일하게 매칭되는 webhook을 Promise.all로 동시에 여러 건 발사했을 때
 *       정확히 1건만 matched=true이고, 나머지는 모두 안전하게 거부되며
 *       (already_verified 또는 no_session_match — 둘 다 하이재킹 없음을 의미),
 *       세션은 단 한 번만 verified, usage 로그도 단 한 건만 기록된다.
 *     - status=pending 조건부 UPDATE 가드를 결정론적으로 증명: 세션 행을
 *       FOR UPDATE로 잠가 SELECT-이후-UPDATE 레이스 창을 강제하면, 패자 요청은
 *       반드시 already_verified로 거부되고 usage도 기록하지 않는다.
 *     - 서로 다른 두 세션을 동시에 처리해도 교차 매칭 없이 각자 검증된다.
 *  7. 프로브 알림 전환 회귀 — 스케줄러가 "상태 전환" 순간에만 알림을 보내는지.
 *     - 실제 sms 라우터를 임시 포트에 띄우고 기기 revoke/복구로 ok/fail을 만들어
 *       runProbeOnce를 ok→fail→fail→ok 순서로 4회 호출한다.
 *     - sendAlert(알림 발송)가 정확히 두 전환(장애 1 + 복구 1)에서만 호출되고,
 *       반복 실패 사이클에는 호출되지 않음을 확인한다.
 *  10. 알림 발송 실패 시 다음 주기 재시도 — ok→fail 전환 주기에 sendAlert가
 *      false를 반환하면(실제 sendSmsProbeAlert 실패 계약) baseline(lastOk)이
 *      전진하지 않아 다음 주기에 재시도됨을 검증한다.
 *      재시도 성공 후에는 baseline이 전진해 반복 fail에서 스팸이 없음을 확인한다.
 *  8. (선택) PROD_DEVICE_ID + PROD_DEVICE_SECRET 환경변수가 설정돼 있으면
 *     실제 운영 webhook 엔드포인트에 서명 요청을 보내 200/401을 검증한다.
 *
 * 실행:
 *   pnpm --filter @workspace/api-server run verify:sms
 *
 * 환경변수:
 *   WEBHOOK_URL            빌드/검증에 사용할 webhook URL (기본: 운영 도메인)
 *   SKIP_APK_BUILD=1       APK를 새로 빌드하지 않고 커밋된 기존 APK를 검사
 *                          (Android SDK가 없는 환경에서 dex/auth 점검만 할 때)
 *   PROD_DEVICE_ID         운영 sms_devices 테이블의 기기 UUID (step 5 활성화)
 *   PROD_DEVICE_SECRET     해당 기기의 secret (step 5 활성화)
 *   PROD_WEBHOOK_URL       운영 webhook URL (기본: https://api.verify.me.kr/api/v1/sms/webhook)
 *
 * 종료 코드: 모든 점검 통과 시 0, 하나라도 실패 시 1.
 */
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, readFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import crypto from "node:crypto";
import type { AddressInfo } from "node:net";
import express from "express";
import { eq, and, gte } from "drizzle-orm";
import {
  db,
  pool,
  smsDevicesTable,
  verificationSessionsTable,
  usersTable,
  usageLogsTable,
  smsProbeResultsTable,
} from "@workspace/db";
import smsRouter from "../src/routes/sms.js";
import { runSmsForwardingProbe } from "../src/lib/sms-probe.js";
import { sendSmsProbeAlert } from "../src/lib/email.js";
import {
  runProbeOnce,
  __setProbeAlertBaselineForTest,
} from "../src/lib/sms-probe-scheduler.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
const WORKSPACE_DIR = resolve(__dirname, "../../..");
const DEFAULT_WEBHOOK_URL = "https://api.verify.me.kr/api/v1/sms/webhook";
const WEBHOOK_URL = process.env["WEBHOOK_URL"] ?? DEFAULT_WEBHOOK_URL;
const SKIP_APK_BUILD = process.env["SKIP_APK_BUILD"] === "1";
const APK_PATH = join(WORKSPACE_DIR, "artifacts/sms-receiver/sms-receiver.apk");

const PROD_DEVICE_ID = process.env["PROD_DEVICE_ID"] ?? "";
const PROD_DEVICE_SECRET = process.env["PROD_DEVICE_SECRET"] ?? "";
const PROD_WEBHOOK_URL =
  process.env["PROD_WEBHOOK_URL"] ?? "https://api.verify.me.kr/api/v1/sms/webhook";

let failures = 0;
function pass(msg: string) {
  console.log(`  ✓ ${msg}`);
}
function fail(msg: string) {
  failures++;
  console.error(`  ✗ ${msg}`);
}

// ---------------------------------------------------------------------------
// 1. APK 빌드 (또는 기존 APK 사용)
// ---------------------------------------------------------------------------
function buildOrLocateApk(): void {
  console.log("=== 1. APK 빌드 ===");
  if (SKIP_APK_BUILD) {
    if (!existsSync(APK_PATH)) {
      fail(`SKIP_APK_BUILD=1 이지만 기존 APK가 없음: ${APK_PATH}`);
      throw new Error("apk-missing");
    }
    pass(`빌드 건너뜀 — 기존 APK 사용: ${APK_PATH}`);
    return;
  }
  try {
    execFileSync("bash", [join(WORKSPACE_DIR, "scripts/build-apk.sh")], {
      stdio: "inherit",
      env: { ...process.env, WEBHOOK_URL },
    });
    pass("APK 빌드 성공");
  } catch (e) {
    fail(
      `APK 빌드 실패 (${e instanceof Error ? e.message : String(e)}). ` +
        `Android SDK가 없는 환경이라면 SKIP_APK_BUILD=1 로 dex/auth 점검만 수행하세요.`,
    );
    throw new Error("build-failed");
  }
}

// ---------------------------------------------------------------------------
// 2. classes.dex 검사: 플레이스홀더 부재 + URL 존재
// ---------------------------------------------------------------------------
function inspectDex(): void {
  console.log("=== 2. classes.dex 검사 ===");
  const work = mkdtempSync(join(tmpdir(), "apkcheck-"));
  try {
    execFileSync("unzip", ["-o", "-d", work, APK_PATH, "classes.dex"], {
      stdio: "ignore",
    });
    const dexPath = join(work, "classes.dex");
    if (!existsSync(dexPath)) {
      fail("APK 안에서 classes.dex를 찾을 수 없음");
      return;
    }
    const dex = readFileSync(dexPath);
    const dexText = dex.toString("latin1");

    if (dexText.includes("__WEBHOOK")) {
      fail("dex에 미치환 플레이스홀더(__WEBHOOK*)가 남아있음 — URL 주입 실패");
    } else {
      pass("미치환 플레이스홀더(__WEBHOOK*) 없음");
    }

    if (dexText.includes(WEBHOOK_URL)) {
      pass(`주입된 webhook URL 존재: ${WEBHOOK_URL}`);
    } else {
      fail(`dex에서 webhook URL을 찾을 수 없음: ${WEBHOOK_URL}`);
    }
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

// ---------------------------------------------------------------------------
// 로컬 테스트용 express 앱 생성 (app.ts와 동일한 rawBody 미들웨어)
// ---------------------------------------------------------------------------
function buildTestApp() {
  const app = express();
  app.use(
    express.json({
      verify(req: express.Request, _res, buf) {
        (req as express.Request & { rawBody?: Buffer }).rawBody = buf;
      },
    }),
  );
  app.use("/api", smsRouter);
  return app;
}

// ---------------------------------------------------------------------------
// 3. 서명/검증 왕복: 유효 서명 → 200, 잘못된 서명 → 401
//    실제 sms 라우트 + app.ts와 동일한 rawBody 미들웨어로 검증한다.
// ---------------------------------------------------------------------------
async function verifyWebhookAuth(): Promise<void> {
  console.log("=== 3. webhook 서명/검증 왕복 ===");

  const server = buildTestApp().listen(0);
  await new Promise<void>((r) => server.once("listening", () => r()));
  const port = (server.address() as AddressInfo).port;
  const endpoint = `http://127.0.0.1:${port}/api/v1/sms/webhook`;

  const secret = crypto.randomBytes(24).toString("hex");
  let deviceId: string;
  try {
    const [device] = await db
      .insert(smsDevicesTable)
      .values({ label: "verify-harness-temp", secret })
      .returning({ id: smsDevicesTable.id });
    deviceId = device!.id;
  } catch (e) {
    await new Promise<void>((r) => server.close(() => r()));
    throw new Error(
      `임시 기기 등록 실패 (DATABASE_URL의 sms_devices 테이블 확인 필요). ` +
        `스키마가 없으면 먼저 'pnpm --filter @workspace/db run push'를 실행하세요. ` +
        `원본 오류: ${e instanceof Error ? e.message : String(e)}`,
    );
  }

  try {
    // OTP 세션과 매칭되지 않는 임의 본문 — 인증만 통과하면 200을 받는다.
    const payload = JSON.stringify({
      from: "01000000000",
      body: "[verify-harness] no matching session",
      receivedAt: Date.now(),
    });
    const goodSig =
      "sha256=" + crypto.createHmac("sha256", secret).update(payload).digest("hex");

    const okRes = await fetch(endpoint, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Signature": goodSig,
        "X-Device-Id": deviceId,
      },
      body: payload,
    });
    if (okRes.status === 200) {
      pass("유효한 서명 → HTTP 200 (인증 통과)");
    } else {
      fail(`유효한 서명인데 HTTP ${okRes.status} (200 기대)`);
    }

    const badRes = await fetch(endpoint, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Signature": "sha256=" + "0".repeat(64),
        "X-Device-Id": deviceId,
      },
      body: payload,
    });
    if (badRes.status === 401) {
      pass("잘못된 서명 → HTTP 401 (거부)");
    } else {
      fail(`잘못된 서명인데 HTTP ${badRes.status} (401 기대)`);
    }
  } finally {
    await db.delete(smsDevicesTable).where(eq(smsDevicesTable.id, deviceId));
    await new Promise<void>((r) => server.close(() => r()));
  }
}

// ---------------------------------------------------------------------------
// 4. OTP 왕복 전체 테스트
//    실제 세션을 DB에 등록 → webhook POST로 일치하는 OTP 전달
//    → 세션 status가 "verified"로 바뀌었는지 확인
// ---------------------------------------------------------------------------
async function verifyOtpRoundTrip(): Promise<void> {
  console.log("=== 4. OTP 왕복 전체 ===");

  const server = buildTestApp().listen(0);
  await new Promise<void>((r) => server.once("listening", () => r()));
  const port = (server.address() as AddressInfo).port;
  const endpoint = `http://127.0.0.1:${port}/api/v1/sms/webhook`;

  const secret = crypto.randomBytes(24).toString("hex");
  const testOtp = String(crypto.randomInt(100000, 999999));
  const testPhone = "01099999" + String(crypto.randomInt(100, 999));
  const suffix = crypto.randomBytes(4).toString("hex");
  const testEmail = `verify-harness-${suffix}@__test.internal`;

  let deviceId: string | undefined;
  let sessionId: string | undefined;
  let userId: string | undefined;

  try {
    // 임시 기기 등록
    const [device] = await db
      .insert(smsDevicesTable)
      .values({ label: `verify-harness-otp-${suffix}`, secret })
      .returning({ id: smsDevicesTable.id });
    deviceId = device!.id;

    // 임시 사용자 등록 (FK 만족 목적)
    const [user] = await db
      .insert(usersTable)
      .values({
        email: testEmail,
        passwordHash: "x",
        name: "verify-harness",
        company: "verify-harness",
      })
      .returning({ id: usersTable.id });
    userId = user!.id;

    // 임시 SMS 인증 세션 등록
    const expiresAt = new Date(Date.now() + 10 * 60 * 1000);
    const [session] = await db
      .insert(verificationSessionsTable)
      .values({
        userId,
        method: "sms",
        status: "pending",
        phone: testPhone,
        metadata: JSON.stringify({ otp: testOtp }),
        expiresAt,
      })
      .returning({ id: verificationSessionsTable.id });
    sessionId = session!.id;

    pass(`임시 세션 생성 (sessionId=${sessionId}, otp=${testOtp}, phone=${testPhone})`);

    // OTP와 발신번호가 일치하는 webhook POST 전송
    const payload = JSON.stringify({
      from: testPhone,
      body: `[verify-harness] 인증번호: ${testOtp}`,
      receivedAt: Date.now(),
    });
    const sig = "sha256=" + crypto.createHmac("sha256", secret).update(payload).digest("hex");

    const res = await fetch(endpoint, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Signature": sig,
        "X-Device-Id": deviceId,
      },
      body: payload,
    });

    if (res.status !== 200) {
      const body = await res.text().catch(() => "");
      fail(`webhook POST 실패 — HTTP ${res.status}: ${body}`);
      return;
    }

    const json = (await res.json()) as { matched?: boolean };
    if (!json.matched) {
      fail(`webhook 응답이 matched=false — OTP/발신번호 매칭 실패: ${JSON.stringify(json)}`);
      return;
    }

    // DB에서 세션 상태 재조회
    const [updated] = await db
      .select({ status: verificationSessionsTable.status })
      .from(verificationSessionsTable)
      .where(eq(verificationSessionsTable.id, sessionId))
      .limit(1);

    if (updated?.status === "verified") {
      pass(`세션 status → "verified" (OTP 왕복 전체 성공)`);
    } else {
      fail(`세션 status가 "verified"가 아님 — 현재: "${updated?.status ?? "알 수 없음"}"`);
    }
  } catch (e) {
    if (e instanceof Error && e.message.includes("sms_devices")) {
      throw e;
    }
    fail(`OTP 왕복 중 예기치 못한 오류: ${e instanceof Error ? e.message : String(e)}`);
  } finally {
    if (sessionId) {
      await db
        .delete(verificationSessionsTable)
        .where(eq(verificationSessionsTable.id, sessionId))
        .catch(() => {});
    }
    if (userId) {
      await db
        .delete(usersTable)
        .where(eq(usersTable.id, userId))
        .catch(() => {});
    }
    if (deviceId) {
      await db.delete(smsDevicesTable).where(eq(smsDevicesTable.id, deviceId)).catch(() => {});
    }
    await new Promise<void>((r) => server.close(() => r()));
  }
}

// ---------------------------------------------------------------------------
// 5. 다중 기기·세션 격리 엣지 케이스
//    실제 운영에서 관리자가 기기를 여러 대 다루기 시작했을 때의 회귀를 막는다.
// ---------------------------------------------------------------------------
async function verifyMultiDeviceAndSessionIsolation(): Promise<void> {
  console.log("=== 5. 다중 기기·세션 격리 엣지 케이스 ===");

  const server = buildTestApp().listen(0);
  await new Promise<void>((r) => server.once("listening", () => r()));
  const port = (server.address() as AddressInfo).port;
  const endpoint = `http://127.0.0.1:${port}/api/v1/sms/webhook`;

  const sign = (secret: string, payload: string): string =>
    "sha256=" + crypto.createHmac("sha256", secret).update(payload).digest("hex");

  const post = (payload: string, headers: Record<string, string>) =>
    fetch(endpoint, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...headers },
      body: payload,
    });

  const createdDeviceIds: string[] = [];
  const createdUserIds: string[] = [];
  const createdSessionIds: string[] = [];

  try {
    const suffix = crypto.randomBytes(4).toString("hex");
    const secretActive = crypto.randomBytes(24).toString("hex");
    const secretRevoked = crypto.randomBytes(24).toString("hex");

    // 활성 기기 + (나중에 revoke할) 또 다른 기기를 등록
    let activeId: string;
    let revokedId: string;
    try {
      const [active] = await db
        .insert(smsDevicesTable)
        .values({ label: `verify-harness-active-${suffix}`, secret: secretActive })
        .returning({ id: smsDevicesTable.id });
      activeId = active!.id;
      createdDeviceIds.push(activeId);

      const [toRevoke] = await db
        .insert(smsDevicesTable)
        .values({ label: `verify-harness-revoked-${suffix}`, secret: secretRevoked })
        .returning({ id: smsDevicesTable.id });
      revokedId = toRevoke!.id;
      createdDeviceIds.push(revokedId);
    } catch (e) {
      throw new Error(
        `임시 기기 등록 실패 (DATABASE_URL의 sms_devices 테이블 확인 필요). ` +
          `스키마가 없으면 먼저 'pnpm --filter @workspace/db run push'를 실행하세요. ` +
          `원본 오류: ${e instanceof Error ? e.message : String(e)}`,
      );
    }

    // 두 번째 기기를 revoke (관리자가 분실 기기를 폐기하는 흐름과 동일)
    await db
      .update(smsDevicesTable)
      .set({ revokedAt: new Date() })
      .where(eq(smsDevicesTable.id, revokedId));

    const noMatchPayload = JSON.stringify({
      from: "01000000000",
      body: "[verify-harness] no matching session",
      receivedAt: Date.now(),
    });

    // --- (a) revoke된 기기 secret은 활성 기기가 남아있어도 거부된다 ---
    // a-1: X-Device-Id를 명시한 fast-path
    const revokedFast = await post(noMatchPayload, {
      "X-Signature": sign(secretRevoked, noMatchPayload),
      "X-Device-Id": revokedId,
    });
    if (revokedFast.status === 401) {
      pass("revoke된 기기(+X-Device-Id) → HTTP 401 (거부)");
    } else {
      fail(`revoke된 기기(+X-Device-Id)인데 HTTP ${revokedFast.status} (401 기대)`);
    }

    // a-2: X-Device-Id 없이 fallback 전체 순회 — revoke된 기기는 순회 대상에서 빠진다
    const revokedScan = await post(noMatchPayload, {
      "X-Signature": sign(secretRevoked, noMatchPayload),
    });
    if (revokedScan.status === 401) {
      pass("revoke된 기기(헤더 없음, fallback 순회) → HTTP 401 (거부)");
    } else {
      fail(`revoke된 기기(헤더 없음)인데 HTTP ${revokedScan.status} (401 기대)`);
    }

    // a-3: 활성 기기는 revoke 작업 후에도 정상 통과 (다른 기기 폐기가 영향 없음)
    const activeFast = await post(noMatchPayload, {
      "X-Signature": sign(secretActive, noMatchPayload),
      "X-Device-Id": activeId,
    });
    if (activeFast.status === 200) {
      pass("활성 기기(+X-Device-Id) → HTTP 200 (통과)");
    } else {
      fail(`활성 기기(+X-Device-Id)인데 HTTP ${activeFast.status} (200 기대)`);
    }

    // --- (b) X-Device-Id 헤더 없이도 fallback 순회로 활성 기기와 매칭된다 ---
    const activeScan = await post(noMatchPayload, {
      "X-Signature": sign(secretActive, noMatchPayload),
    });
    if (activeScan.status === 200) {
      pass("활성 기기(헤더 없음, fallback 순회) → HTTP 200 (통과)");
    } else {
      fail(`활성 기기(헤더 없음)인데 HTTP ${activeScan.status} (200 기대)`);
    }

    // --- (c) 발신번호가 다른 pending 세션 2건 — 한쪽만 verified, 다른쪽 pending 유지 ---
    // 두 세션에 일부러 같은 OTP를 부여해, 매칭이 OTP가 아니라 발신번호로
    // 올바르게 격리되는지(교차 매칭이 없는지) 확인한다.
    const sharedOtp = String(crypto.randomInt(100000, 999999));
    const phoneTarget = "01088" + String(crypto.randomInt(100000, 999999));
    const phoneOther = "01077" + String(crypto.randomInt(100000, 999999));

    const mkSession = async (phone: string): Promise<string> => {
      const [user] = await db
        .insert(usersTable)
        .values({
          email: `verify-harness-iso-${crypto.randomBytes(4).toString("hex")}@__test.internal`,
          passwordHash: "x",
          name: "verify-harness",
          company: "verify-harness",
        })
        .returning({ id: usersTable.id });
      createdUserIds.push(user!.id);
      const [session] = await db
        .insert(verificationSessionsTable)
        .values({
          userId: user!.id,
          method: "sms",
          status: "pending",
          phone,
          metadata: JSON.stringify({ otp: sharedOtp }),
          expiresAt: new Date(Date.now() + 10 * 60 * 1000),
        })
        .returning({ id: verificationSessionsTable.id });
      createdSessionIds.push(session!.id);
      return session!.id;
    };

    const targetSessionId = await mkSession(phoneTarget);
    const otherSessionId = await mkSession(phoneOther);
    pass(
      `발신번호가 다른 pending 세션 2건 생성 (target=${phoneTarget}, other=${phoneOther}, otp=${sharedOtp})`,
    );

    // target 번호로 온 SMS만 전달
    const isoPayload = JSON.stringify({
      from: phoneTarget,
      body: `[verify-harness] 인증번호: ${sharedOtp}`,
      receivedAt: Date.now(),
    });
    const isoRes = await post(isoPayload, {
      "X-Signature": sign(secretActive, isoPayload),
      "X-Device-Id": activeId,
    });

    if (isoRes.status !== 200) {
      const body = await isoRes.text().catch(() => "");
      fail(`세션 격리 webhook POST 실패 — HTTP ${isoRes.status}: ${body}`);
    } else {
      const json = (await isoRes.json()) as { matched?: boolean };
      if (!json.matched) {
        fail(`세션 격리 webhook이 matched=false — 발신번호 매칭 실패: ${JSON.stringify(json)}`);
      }
    }

    const [target] = await db
      .select({ status: verificationSessionsTable.status })
      .from(verificationSessionsTable)
      .where(eq(verificationSessionsTable.id, targetSessionId))
      .limit(1);
    const [other] = await db
      .select({ status: verificationSessionsTable.status })
      .from(verificationSessionsTable)
      .where(eq(verificationSessionsTable.id, otherSessionId))
      .limit(1);

    if (target?.status === "verified") {
      pass(`대상 세션(${phoneTarget}) → "verified"`);
    } else {
      fail(`대상 세션이 "verified"가 아님 — 현재: "${target?.status ?? "알 수 없음"}"`);
    }
    if (other?.status === "pending") {
      pass(`다른 세션(${phoneOther}) → "pending" 유지 (교차 매칭 없음)`);
    } else {
      fail(
        `다른 세션이 영향받음 — "pending"이어야 하는데 현재: "${other?.status ?? "알 수 없음"}"`,
      );
    }
  } finally {
    for (const id of createdSessionIds) {
      await db
        .delete(verificationSessionsTable)
        .where(eq(verificationSessionsTable.id, id))
        .catch(() => {});
    }
    for (const id of createdUserIds) {
      await db.delete(usersTable).where(eq(usersTable.id, id)).catch(() => {});
    }
    for (const id of createdDeviceIds) {
      await db.delete(smsDevicesTable).where(eq(smsDevicesTable.id, id)).catch(() => {});
    }
    await new Promise<void>((r) => server.close(() => r()));
  }
}

// ---------------------------------------------------------------------------
// 6. 동시성(병렬) 레이스
//    동일하게 매칭되는 webhook이 동시에 여러 번 도착해도(중복 전달/재시도)
//    세션은 단 한 번만 verified 되고 usage 로그도 단 한 건만 남는다.
//    서로 다른 두 세션이 동시에 처리돼도 교차 매칭이 없다.
// ---------------------------------------------------------------------------
async function verifyConcurrentWebhookRace(): Promise<void> {
  console.log("=== 6. 동시성 레이스(병렬 webhook) ===");

  const server = buildTestApp().listen(0);
  await new Promise<void>((r) => server.once("listening", () => r()));
  const port = (server.address() as AddressInfo).port;
  const endpoint = `http://127.0.0.1:${port}/api/v1/sms/webhook`;

  const sign = (secret: string, payload: string): string =>
    "sha256=" + crypto.createHmac("sha256", secret).update(payload).digest("hex");
  const post = (payload: string, headers: Record<string, string>) =>
    fetch(endpoint, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...headers },
      body: payload,
    });

  const createdDeviceIds: string[] = [];
  const createdUserIds: string[] = [];
  const createdSessionIds: string[] = [];

  const countUsage = async (userId: string): Promise<number> => {
    const rows = await db
      .select({ id: usageLogsTable.id })
      .from(usageLogsTable)
      .where(eq(usageLogsTable.userId, userId));
    return rows.length;
  };

  const mkSession = async (
    phone: string,
    otp: string,
  ): Promise<{ sessionId: string; userId: string }> => {
    const [user] = await db
      .insert(usersTable)
      .values({
        email: `verify-harness-race-${crypto.randomBytes(4).toString("hex")}@__test.internal`,
        passwordHash: "x",
        name: "verify-harness",
        company: "verify-harness",
      })
      .returning({ id: usersTable.id });
    createdUserIds.push(user!.id);
    const [session] = await db
      .insert(verificationSessionsTable)
      .values({
        userId: user!.id,
        method: "sms",
        status: "pending",
        phone,
        metadata: JSON.stringify({ otp }),
        expiresAt: new Date(Date.now() + 10 * 60 * 1000),
      })
      .returning({ id: verificationSessionsTable.id });
    createdSessionIds.push(session!.id);
    return { sessionId: session!.id, userId: user!.id };
  };

  try {
    const suffix = crypto.randomBytes(4).toString("hex");
    const secret = crypto.randomBytes(24).toString("hex");

    let deviceId: string;
    try {
      const [device] = await db
        .insert(smsDevicesTable)
        .values({ label: `verify-harness-race-${suffix}`, secret })
        .returning({ id: smsDevicesTable.id });
      deviceId = device!.id;
      createdDeviceIds.push(deviceId);
    } catch (e) {
      throw new Error(
        `임시 기기 등록 실패 (DATABASE_URL의 sms_devices 테이블 확인 필요). ` +
          `스키마가 없으면 먼저 'pnpm --filter @workspace/db run push'를 실행하세요. ` +
          `원본 오류: ${e instanceof Error ? e.message : String(e)}`,
      );
    }

    // --- (a) 동일 세션에 매칭되는 webhook을 N건 동시 발사 ---
    const otp = String(crypto.randomInt(100000, 999999));
    const phone = "01066" + String(crypto.randomInt(100000, 999999));
    const { sessionId, userId } = await mkSession(phone, otp);

    const payload = JSON.stringify({
      from: phone,
      body: `[verify-harness] 인증번호: ${otp}`,
      receivedAt: Date.now(),
    });
    const sig = sign(secret, payload);
    const N = 8;

    const results = await Promise.all(
      Array.from({ length: N }, () =>
        post(payload, { "X-Signature": sig, "X-Device-Id": deviceId }),
      ),
    );
    const bodies = await Promise.all(
      results.map(async (r) => ({
        status: r.status,
        json: (await r.json().catch(() => ({}))) as {
          matched?: boolean;
          reason?: string;
        },
      })),
    );

    if (bodies.every((b) => b.status === 200)) {
      pass(`동일 세션 동시 webhook ${N}건 모두 HTTP 200 (인증 통과)`);
    } else {
      fail(`동시 webhook 중 일부가 200이 아님: ${bodies.map((b) => b.status).join(",")}`);
    }

    const matchedCount = bodies.filter((b) => b.json.matched === true).length;
    if (matchedCount === 1) {
      pass(`동시 webhook ${N}건 중 정확히 1건만 matched=true`);
    } else {
      fail(`matched=true가 정확히 1건이어야 하는데 ${matchedCount}건 (세션 하이재킹 위험)`);
    }

    // 승자를 제외한 나머지는 모두 안전하게 거부돼야 한다. 거부 지점은 타이밍에
    // 따라 둘 중 하나다:
    //   - already_verified : SELECT에서 pending을 봤지만 조건부 UPDATE(status=pending
    //     가드)에서 rowCount=0 → 원자적 가드가 이중 인증을 차단한 경로.
    //   - no_session_match : 승자가 이미 commit한 뒤 SELECT가 돌아 pending 세션이
    //     아예 안 보인 경로.
    // 둘 다 "남의 인증코드를 가로채지 못함"을 의미하므로 모두 안전 거부로 인정한다.
    const alreadyVerified = bodies.filter(
      (b) => b.json.matched === false && b.json.reason === "already_verified",
    ).length;
    const noSessionMatch = bodies.filter(
      (b) => b.json.matched === false && b.json.reason === "no_session_match",
    ).length;
    const safeRejections = alreadyVerified + noSessionMatch;
    if (safeRejections === N - 1) {
      pass(
        `나머지 ${N - 1}건 모두 안전하게 거부 ` +
          `(already_verified=${alreadyVerified}, no_session_match=${noSessionMatch}) — 하이재킹 없음`,
      );
    } else {
      fail(
        `나머지 ${N - 1}건이 안전 거부여야 하는데 ${safeRejections}건 ` +
          `(응답: ${JSON.stringify(bodies.map((b) => b.json))})`,
      );
    }

    const [racedSession] = await db
      .select({ status: verificationSessionsTable.status })
      .from(verificationSessionsTable)
      .where(eq(verificationSessionsTable.id, sessionId))
      .limit(1);
    if (racedSession?.status === "verified") {
      pass(`세션이 단 한 번 verified로 전환`);
    } else {
      fail(`세션 status가 "verified"가 아님 — 현재: "${racedSession?.status ?? "알 수 없음"}"`);
    }

    const usageCount = await countUsage(userId);
    if (usageCount === 1) {
      pass(`usage 로그 정확히 1건 (이중 과금 없음)`);
    } else {
      fail(`usage 로그가 1건이어야 하는데 ${usageCount}건 (이중 과금 위험)`);
    }

    // --- (a-2) already_verified 원자적 가드 경로를 결정론적으로 증명 ---
    // (a)의 병렬 발사는 실제 타이밍을 모사하지만, 패자가 SELECT 단계(no_session_match)에서
    //  걸러질 수도 있어 status=pending 조건부 UPDATE 가드가 매번 작동한다는 보장은 못 한다.
    //  여기서는 핸들러의 SELECT(pending 확인)와 UPDATE 사이의 레이스 창을 인위적으로 강제해
    //  가드(already_verified)가 확실히 작동하는지 명시적으로 검증한다.
    //  방법: 별도 커넥션에서 세션 행을 FOR UPDATE로 잠근 뒤 webhook을 발사한다.
    //   → 핸들러는 (잠금 없는) SELECT에서 pending을 보고, UPDATE에서 우리 잠금에 막힌다.
    //   → 우리가 먼저 verified로 바꾸고 commit하면, 깨어난 핸들러의 UPDATE는
    //     WHERE status='pending' 재평가에서 0행 → already_verified를 반환해야 한다.
    {
      const guardOtp = String(crypto.randomInt(100000, 999999));
      const guardPhone = "01033" + String(crypto.randomInt(100000, 999999));
      const { sessionId: guardSessionId, userId: guardUserId } = await mkSession(
        guardPhone,
        guardOtp,
      );
      const guardPayload = JSON.stringify({
        from: guardPhone,
        body: `[verify-harness] 인증번호: ${guardOtp}`,
        receivedAt: Date.now(),
      });
      const guardSig = sign(secret, guardPayload);

      const client = await pool.connect();
      let guardReason: string | undefined;
      try {
        await client.query("BEGIN");
        // 세션 행을 잠가 핸들러의 UPDATE가 우리 commit까지 대기하게 만든다.
        await client.query(
          "SELECT id FROM verification_sessions WHERE id = $1 FOR UPDATE",
          [guardSessionId],
        );

        // webhook 발사: 핸들러 SELECT는 pending을 보고, 이어지는 UPDATE가 잠금에 막힌다.
        const respPromise = post(guardPayload, {
          "X-Signature": guardSig,
          "X-Device-Id": deviceId,
        });

        // 핸들러가 SELECT를 끝내고 UPDATE에서 블록될 시간을 충분히 준다.
        await new Promise<void>((r) => setTimeout(r, 400));

        // 우리가 먼저 verified로 전환하고 commit → 잠금 해제 → 핸들러 UPDATE 재평가.
        await client.query(
          "UPDATE verification_sessions SET status = 'verified', verified_at = now() WHERE id = $1",
          [guardSessionId],
        );
        await client.query("COMMIT");

        const resp = await respPromise;
        guardReason = (
          (await resp.json().catch(() => ({}))) as { reason?: string }
        ).reason;
      } catch (e) {
        await client.query("ROLLBACK").catch(() => {});
        fail(`가드 경로 강제 중 오류: ${e instanceof Error ? e.message : String(e)}`);
      } finally {
        client.release();
      }

      if (guardReason === "already_verified") {
        pass(`select-before-update 레이스 창 강제 → 패자가 already_verified로 거부 (원자적 가드 증명)`);
      } else {
        fail(`원자적 가드가 already_verified를 반환해야 하는데 reason="${guardReason ?? "알 수 없음"}"`);
      }

      // 가드로 막힌 요청은 logUsage를 호출하지 않아야 한다 (우리가 직접 verified로 바꿨으므로 0건).
      const guardUsage = await countUsage(guardUserId);
      if (guardUsage === 0) {
        pass(`가드로 막힌 요청은 usage를 기록하지 않음 (0건)`);
      } else {
        fail(`가드로 막힌 요청이 usage를 ${guardUsage}건 기록함 (이중 과금 위험)`);
      }
    }

    // --- (b) 서로 다른 두 세션을 동시에 처리 — 교차 매칭 없음 ---
    // 같은 OTP·다른 발신번호의 세션 2건을 만들고, 각 번호로 온 webhook을
    // (세션당 M건씩) 한꺼번에 발사한다. 발신번호로 격리되므로 교차 매칭은 없어야 한다.
    const sharedOtp = String(crypto.randomInt(100000, 999999));
    const phoneA = "01055" + String(crypto.randomInt(100000, 999999));
    const phoneB = "01044" + String(crypto.randomInt(100000, 999999));
    const a = await mkSession(phoneA, sharedOtp);
    const b = await mkSession(phoneB, sharedOtp);

    const mkPayload = (p: string) =>
      JSON.stringify({
        from: p,
        body: `[verify-harness] 인증번호: ${sharedOtp}`,
        receivedAt: Date.now(),
      });
    const payloadA = mkPayload(phoneA);
    const payloadB = mkPayload(phoneB);
    const M = 4;

    const mixed = [
      ...Array.from({ length: M }, () => ({ which: "A" as const, p: payloadA })),
      ...Array.from({ length: M }, () => ({ which: "B" as const, p: payloadB })),
    ];
    const mixedResults = await Promise.all(
      mixed.map(async (m) => {
        const res = await post(m.p, {
          "X-Signature": sign(secret, m.p),
          "X-Device-Id": deviceId,
        });
        return {
          which: m.which,
          json: (await res.json().catch(() => ({}))) as {
            matched?: boolean;
            reason?: string;
          },
        };
      }),
    );

    const aMatched = mixedResults.filter(
      (r) => r.which === "A" && r.json.matched === true,
    ).length;
    const bMatched = mixedResults.filter(
      (r) => r.which === "B" && r.json.matched === true,
    ).length;
    if (aMatched === 1 && bMatched === 1) {
      pass(`두 세션 각각 정확히 1건씩만 matched=true (동시 처리, 교차 매칭 없음)`);
    } else {
      fail(`A/B 각 1건씩 matched여야 하는데 A=${aMatched}, B=${bMatched}`);
    }

    const [sa] = await db
      .select({ status: verificationSessionsTable.status })
      .from(verificationSessionsTable)
      .where(eq(verificationSessionsTable.id, a.sessionId))
      .limit(1);
    const [sb] = await db
      .select({ status: verificationSessionsTable.status })
      .from(verificationSessionsTable)
      .where(eq(verificationSessionsTable.id, b.sessionId))
      .limit(1);
    if (sa?.status === "verified" && sb?.status === "verified") {
      pass(`두 세션 모두 verified (각자 자기 발신번호로만 검증)`);
    } else {
      fail(`두 세션 모두 verified여야 하는데 A="${sa?.status ?? "알 수 없음"}", B="${sb?.status ?? "알 수 없음"}"`);
    }

    const usageA = await countUsage(a.userId);
    const usageB = await countUsage(b.userId);
    if (usageA === 1 && usageB === 1) {
      pass(`두 세션 각각 usage 로그 1건씩 (교차/중복 과금 없음)`);
    } else {
      fail(`각 세션 usage 1건씩이어야 하는데 A=${usageA}, B=${usageB}`);
    }
  } catch (e) {
    if (e instanceof Error && e.message.includes("sms_devices")) {
      throw e;
    }
    fail(`동시성 레이스 중 예기치 못한 오류: ${e instanceof Error ? e.message : String(e)}`);
  } finally {
    for (const id of createdSessionIds) {
      await db
        .delete(verificationSessionsTable)
        .where(eq(verificationSessionsTable.id, id))
        .catch(() => {});
    }
    for (const id of createdUserIds) {
      await db.delete(usersTable).where(eq(usersTable.id, id)).catch(() => {});
    }
    for (const id of createdDeviceIds) {
      await db.delete(smsDevicesTable).where(eq(smsDevicesTable.id, id)).catch(() => {});
    }
    await new Promise<void>((r) => server.close(() => r()));
  }
}

// ---------------------------------------------------------------------------
// 7. 프로브 알림 전환 회귀 테스트 (ok → fail → fail → ok)
//    스케줄러는 "상태가 전환되는 순간"에만 알림 메일을 보낸다(반복 실패엔 미발송).
//    이 전환 로직이 향후 리팩터로 조용히 깨지지 않도록, 실제 sms 라우터를 임시
//    포트에 띄우고 기기 revoke/복구로 ok/fail을 만들어 runProbeOnce를 4회 호출하며,
//    sendAlert가 정확히 두 전환(장애 1 + 복구 1)에서만 불리는지 검증한다.
// ---------------------------------------------------------------------------
function restoreEnv(key: string, value: string | undefined): void {
  if (value === undefined) delete process.env[key];
  else process.env[key] = value;
}

async function verifyProbeAlertTransitions(): Promise<void> {
  console.log("=== 7. 프로브 알림 전환 (ok→fail→fail→ok) ===");

  const server = buildTestApp().listen(0);
  await new Promise<void>((r) => server.once("listening", () => r()));
  const port = (server.address() as AddressInfo).port;
  const endpoint = `http://127.0.0.1:${port}/api/v1/sms/webhook`;

  const secret = crypto.randomBytes(24).toString("hex");
  const testStart = new Date();

  // 프로브가 운영이 아닌 로컬 라우터를 두드리도록 env를 임시로 가리킨다(끝나면 복원).
  const savedEnv = {
    id: process.env["PROD_DEVICE_ID"],
    secret: process.env["PROD_DEVICE_SECRET"],
    url: process.env["PROD_WEBHOOK_URL"],
  };

  // 실제 메일 발송 대신 호출만 기록하는 스파이.
  const alertCalls: Array<{ ok: boolean; detail: string; checkedAt: Date }> = [];
  const sendAlertSpy = async (opts: {
    ok: boolean;
    detail: string;
    checkedAt: Date;
  }): Promise<boolean> => {
    alertCalls.push(opts);
    return true;
  };

  let deviceId: string | undefined;

  try {
    try {
      const [device] = await db
        .insert(smsDevicesTable)
        .values({
          label: `verify-harness-probe-${crypto.randomBytes(4).toString("hex")}`,
          secret,
        })
        .returning({ id: smsDevicesTable.id });
      deviceId = device!.id;
    } catch (e) {
      throw new Error(
        `임시 기기 등록 실패 (DATABASE_URL의 sms_devices 테이블 확인 필요). ` +
          `스키마가 없으면 먼저 'pnpm --filter @workspace/db run push'를 실행하세요. ` +
          `원본 오류: ${e instanceof Error ? e.message : String(e)}`,
      );
    }

    process.env["PROD_DEVICE_ID"] = deviceId;
    process.env["PROD_DEVICE_SECRET"] = secret;
    process.env["PROD_WEBHOOK_URL"] = endpoint;

    // baseline=ok: 첫 ok 프로브는 "전환"이 아니므로 알림이 없어야 한다.
    // (DB에 남은 과거 행에 흔들리지 않도록 baseline을 명시적으로 고정한다.)
    __setProbeAlertBaselineForTest(true);

    // (1) ok — 활성 기기 → 유효 서명 200 / 잘못된 서명 401. 전환 아님 → 알림 0건.
    await runProbeOnce({ sendAlert: sendAlertSpy });
    if (alertCalls.length === 0) {
      pass("ok (baseline ok) → 알림 없음 (전환 아님)");
    } else {
      fail(`첫 ok에서 알림이 발송됨 (누적 ${alertCalls.length}건) — 전환이 아닌데 발송`);
    }

    // (2) fail — 기기 revoke → 유효 서명도 401 → 프로브 ok=false. ok→fail 전환 → 경보 1건.
    await db
      .update(smsDevicesTable)
      .set({ revokedAt: new Date() })
      .where(eq(smsDevicesTable.id, deviceId));
    await runProbeOnce({ sendAlert: sendAlertSpy });
    if (alertCalls.length === 1 && alertCalls[0]!.ok === false) {
      pass("ok→fail 전환 → 장애 경보 1건 (ok=false)");
    } else {
      fail(
        `ok→fail 전환에서 장애 경보 1건(ok=false)이어야 하는데 ` +
          `누적 ${alertCalls.length}건 (${JSON.stringify(alertCalls.map((a) => a.ok))})`,
      );
    }

    // (3) fail 반복 — 같은 실패 상태 유지. 전환 아님 → 추가 알림 없음 (스팸 방지).
    await runProbeOnce({ sendAlert: sendAlertSpy });
    if (alertCalls.length === 1) {
      pass("fail 반복 → 추가 알림 없음 (스팸 방지)");
    } else {
      fail(`fail 반복에서 추가 알림이 없어야 하는데 누적 ${alertCalls.length}건`);
    }

    // (4) ok — 기기 복구(un-revoke) → 유효 서명 200 / 잘못된 서명 401. fail→ok 전환 → 복구 1건.
    await db
      .update(smsDevicesTable)
      .set({ revokedAt: null })
      .where(eq(smsDevicesTable.id, deviceId));
    await runProbeOnce({ sendAlert: sendAlertSpy });
    if (alertCalls.length === 2 && alertCalls[1]!.ok === true) {
      pass("fail→ok 전환 → 복구 알림 1건 (ok=true)");
    } else {
      fail(
        `fail→ok 전환에서 복구 알림(ok=true)이 와야 하는데 ` +
          `누적 ${alertCalls.length}건 (${JSON.stringify(alertCalls.map((a) => a.ok))})`,
      );
    }

    // 종합: 전체 ok→fail→fail→ok에서 정확히 2건(전환 2회)만, [fail, ok] 순서로 발송.
    const seq = alertCalls.map((a) => a.ok);
    if (seq.length === 2 && seq[0] === false && seq[1] === true) {
      pass("전체 시퀀스 알림 정확히 2건 [fail, ok] — 반복 실패엔 미발송");
    } else {
      fail(`전체 시퀀스 알림이 [false, true] 2건이어야 하는데 ${JSON.stringify(seq)}`);
    }
  } catch (e) {
    if (e instanceof Error && e.message.includes("sms_devices")) throw e;
    fail(`프로브 알림 전환 검증 중 예기치 못한 오류: ${e instanceof Error ? e.message : String(e)}`);
  } finally {
    restoreEnv("PROD_DEVICE_ID", savedEnv.id);
    restoreEnv("PROD_DEVICE_SECRET", savedEnv.secret);
    restoreEnv("PROD_WEBHOOK_URL", savedEnv.url);
    // 전환 baseline을 원래 상태(미확정)로 되돌려 step 8 등에 영향 없게 한다.
    __setProbeAlertBaselineForTest(null);
    // 이 테스트가 만든 probe 결과 행만 정리.
    await db
      .delete(smsProbeResultsTable)
      .where(gte(smsProbeResultsTable.checkedAt, testStart))
      .catch(() => {});
    if (deviceId) {
      await db.delete(smsDevicesTable).where(eq(smsDevicesTable.id, deviceId)).catch(() => {});
    }
    await new Promise<void>((r) => server.close(() => r()));
  }
}

// ---------------------------------------------------------------------------
// 10. 알림 발송 실패 시 다음 주기 재시도 회귀
//
//     ok→fail 전환 주기에 sendAlert가 throw하면:
//       - lastOk가 전진하지 않아야 한다 (baseline 유지).
//       - 다음 주기에도 여전히 "전환"으로 감지해 알림을 재시도해야 한다.
//     재시도 성공 후에는 baseline이 전진해 그 이후 반복 실패엔 알림이 없어야 한다.
// ---------------------------------------------------------------------------
async function verifyAlertRetryOnSendFailure(): Promise<void> {
  console.log("=== 10. 알림 발송 실패 시 다음 주기 재시도 ===");

  const server = buildTestApp().listen(0);
  await new Promise<void>((r) => server.once("listening", () => r()));
  const port = (server.address() as AddressInfo).port;
  const endpoint = `http://127.0.0.1:${port}/api/v1/sms/webhook`;

  const secret = crypto.randomBytes(24).toString("hex");
  const testStart = new Date();

  const savedEnv = {
    id: process.env["PROD_DEVICE_ID"],
    secret: process.env["PROD_DEVICE_SECRET"],
    url: process.env["PROD_WEBHOOK_URL"],
  };

  const alertCalls: Array<{ ok: boolean }> = [];
  let callCount = 0;

  // 첫 번째 호출은 false 반환 (실제 sendSmsProbeAlert가 Resend 실패 시 반환하는 값),
  // 이후는 true 반환 (발송 성공).
  // ※ 실제 sendSmsProbeAlert는 예외를 던지지 않고 false를 반환한다. throw 모사가 아닌
  //   false 반환으로 회귀를 검증해야 프로덕션 실패 경로를 정확히 커버한다.
  const flakyAlertSpy = async (opts: {
    ok: boolean;
    detail: string;
    checkedAt: Date;
  }): Promise<boolean> => {
    callCount++;
    if (callCount === 1) {
      return false; // Resend 일시 장애 모사 (false = 발송 실패)
    }
    alertCalls.push({ ok: opts.ok });
    return true;
  };

  let deviceId: string | undefined;

  try {
    try {
      const [device] = await db
        .insert(smsDevicesTable)
        .values({
          label: `verify-harness-retry-${crypto.randomBytes(4).toString("hex")}`,
          secret,
        })
        .returning({ id: smsDevicesTable.id });
      deviceId = device!.id;
    } catch (e) {
      throw new Error(
        `임시 기기 등록 실패 (DATABASE_URL의 sms_devices 테이블 확인 필요). ` +
          `스키마가 없으면 먼저 'pnpm --filter @workspace/db run push'를 실행하세요. ` +
          `원본 오류: ${e instanceof Error ? e.message : String(e)}`,
      );
    }

    process.env["PROD_DEVICE_ID"] = deviceId;
    process.env["PROD_DEVICE_SECRET"] = secret;
    process.env["PROD_WEBHOOK_URL"] = endpoint;

    // baseline = ok (이전 상태가 정상이었다고 가정)
    __setProbeAlertBaselineForTest(true);

    // (1) ok→fail 전환 — 기기 revoke → 프로브 fail. spy가 throw → baseline 유지.
    await db
      .update(smsDevicesTable)
      .set({ revokedAt: new Date() })
      .where(eq(smsDevicesTable.id, deviceId));

    await runProbeOnce({ sendAlert: flakyAlertSpy });

    // spy가 throw했으므로 alertCalls에는 아무것도 없어야 한다.
    if (alertCalls.length === 0) {
      pass("ok→fail 전환 + sendAlert throw → alertCalls 비어있음 (발송 실패 확인)");
    } else {
      fail(
        `sendAlert가 throw했는데 alertCalls에 ${alertCalls.length}건이 있음`,
      );
    }

    // (2) 같은 상태(fail)지만 baseline이 전진하지 않아 여전히 "전환"으로 감지됨.
    //    이번엔 spy가 성공 → alertCalls에 1건(ok=false), baseline이 fail로 전진.
    await runProbeOnce({ sendAlert: flakyAlertSpy });

    if (alertCalls.length === 1 && alertCalls[0]!.ok === false) {
      pass("다음 주기에 재시도 성공 → alertCalls 1건 (ok=false) — 알림 유실 없음");
    } else {
      fail(
        `다음 주기 재시도에서 alertCalls가 [{ok:false}] 1건이어야 하는데 ` +
          `${JSON.stringify(alertCalls)}`,
      );
    }

    // (3) baseline이 전진했으므로 이후 반복 fail에서는 알림이 없어야 한다 (스팸 방지).
    await runProbeOnce({ sendAlert: flakyAlertSpy });

    if (alertCalls.length === 1) {
      pass("재시도 성공 후 반복 fail → 추가 알림 없음 (스팸 방지)");
    } else {
      fail(
        `재시도 성공 후 반복 fail에서 추가 알림이 없어야 하는데 누적 ${alertCalls.length}건`,
      );
    }
  } catch (e) {
    if (e instanceof Error && e.message.includes("sms_devices")) throw e;
    fail(
      `알림 재시도 검증 중 예기치 못한 오류: ${e instanceof Error ? e.message : String(e)}`,
    );
  } finally {
    restoreEnv("PROD_DEVICE_ID", savedEnv.id);
    restoreEnv("PROD_DEVICE_SECRET", savedEnv.secret);
    restoreEnv("PROD_WEBHOOK_URL", savedEnv.url);
    __setProbeAlertBaselineForTest(null);
    await db
      .delete(smsProbeResultsTable)
      .where(gte(smsProbeResultsTable.checkedAt, testStart))
      .catch(() => {});
    if (deviceId) {
      await db.delete(smsDevicesTable).where(eq(smsDevicesTable.id, deviceId)).catch(() => {});
    }
    await new Promise<void>((r) => server.close(() => r()));
  }
}

// ---------------------------------------------------------------------------
// 8. (선택) 운영 webhook 엔드포인트 직접 프로브
//    PROD_DEVICE_ID + PROD_DEVICE_SECRET 환경변수가 설정된 경우에만 실행.
//    운영 DB에 등록된 기기 secret으로 서명해 200이 오는지 확인하고,
//    잘못된 서명이 401로 거부되는지도 확인한다.
// ---------------------------------------------------------------------------
async function verifyProdEndpoint(): Promise<void> {
  console.log("=== 8. 운영 webhook 엔드포인트 프로브 ===");

  // 스케줄러(`sms-probe-scheduler`)와 동일한 프로브 로직을 공유한다 — 단일 진실원천.
  const result = await runSmsForwardingProbe({
    deviceId: PROD_DEVICE_ID || undefined,
    deviceSecret: PROD_DEVICE_SECRET || undefined,
    webhookUrl: PROD_WEBHOOK_URL,
  });

  if (!result.configured) {
    console.log("  ℹ  PROD_DEVICE_ID / PROD_DEVICE_SECRET 미설정 — 건너뜀");
    console.log(
      "  ℹ  운영 배포 후 확인하려면 환경변수를 설정해 스크립트를 재실행하세요.\n" +
        "     PROD_DEVICE_ID=<uuid> PROD_DEVICE_SECRET=<secret> pnpm --filter @workspace/api-server run verify:sms",
    );
    return;
  }

  if (result.ok) {
    pass(`운영 엔드포인트 프로브 통과 — ${result.detail}`);
  } else {
    fail(`운영 엔드포인트 프로브 실패 — ${result.detail}`);
  }
}

// ---------------------------------------------------------------------------
// 9. 알림 미설정 시 detectably-false 반환 회귀
//    ALERT_EMAIL 또는 RESEND_API_KEY가 없을 때 sendSmsProbeAlert가 false를
//    반환하는지 확인한다. "조용히 true 반환"으로 회귀하면 운영자는 알림이
//    가고 있다고 믿지만 실제론 아무것도 전달되지 않는다.
// ---------------------------------------------------------------------------
async function verifyAlertMisconfigDetectable(): Promise<void> {
  console.log("=== 9. 알림 미설정 시 false 반환 (무음 no-op 회귀 방지) ===");

  const dummyOpts = { ok: false, detail: "test", checkedAt: new Date() };

  const savedEmail = process.env["ALERT_EMAIL"];
  const savedKey = process.env["RESEND_API_KEY"];

  try {
    // (a) ALERT_EMAIL 미설정 → false
    delete process.env["ALERT_EMAIL"];
    process.env["RESEND_API_KEY"] = "dummy-key-for-test";
    const resultNoEmail = await sendSmsProbeAlert(dummyOpts);
    if (resultNoEmail === false) {
      pass("ALERT_EMAIL 미설정 → sendSmsProbeAlert returns false (미설정 감지 가능)");
    } else {
      fail(
        "ALERT_EMAIL 미설정인데 sendSmsProbeAlert가 true를 반환함 — " +
          "운영자는 알림이 전달됐다고 오해하지만 실제로는 아무도 받지 못합니다",
      );
    }

    // (b) RESEND_API_KEY 미설정 → false
    process.env["ALERT_EMAIL"] = "ops@example.com";
    delete process.env["RESEND_API_KEY"];
    const resultNoKey = await sendSmsProbeAlert(dummyOpts);
    if (resultNoKey === false) {
      pass("RESEND_API_KEY 미설정 → sendSmsProbeAlert returns false (미설정 감지 가능)");
    } else {
      fail(
        "RESEND_API_KEY 미설정인데 sendSmsProbeAlert가 true를 반환함 — " +
          "알림 발송이 비활성화됐지만 호출자는 성공으로 인식합니다",
      );
    }

    // (c) 둘 다 미설정 → false
    delete process.env["ALERT_EMAIL"];
    delete process.env["RESEND_API_KEY"];
    const resultNone = await sendSmsProbeAlert(dummyOpts);
    if (resultNone === false) {
      pass("ALERT_EMAIL + RESEND_API_KEY 모두 미설정 → sendSmsProbeAlert returns false");
    } else {
      fail("ALERT_EMAIL + RESEND_API_KEY 모두 미설정인데 sendSmsProbeAlert가 true를 반환함");
    }
  } finally {
    restoreEnv("ALERT_EMAIL", savedEmail);
    restoreEnv("RESEND_API_KEY", savedKey);
  }
}

// ---------------------------------------------------------------------------
async function main(): Promise<void> {
  console.log(`SMS 전달 무결성 검증 (WEBHOOK_URL=${WEBHOOK_URL})\n`);
  try {
    buildOrLocateApk();
    inspectDex();
    await verifyWebhookAuth();
    await verifyOtpRoundTrip();
    await verifyMultiDeviceAndSessionIsolation();
    await verifyConcurrentWebhookRace();
    await verifyProbeAlertTransitions();
    await verifyAlertMisconfigDetectable();
    await verifyAlertRetryOnSendFailure();
    await verifyProdEndpoint();
  } catch (e) {
    if (!(e instanceof Error) || !["apk-missing", "build-failed"].includes(e.message)) {
      fail(`예기치 못한 오류: ${e instanceof Error ? e.message : String(e)}`);
    }
  } finally {
    await pool.end().catch(() => {});
  }

  console.log("");
  if (failures === 0) {
    console.log("✅ 모든 점검 통과");
    process.exit(0);
  } else {
    console.error(`❌ ${failures}개 점검 실패`);
    process.exit(1);
  }
}

void main();
