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
 *  6. (선택) PROD_DEVICE_ID + PROD_DEVICE_SECRET 환경변수가 설정돼 있으면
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
import { eq, and } from "drizzle-orm";
import { db, pool, smsDevicesTable, verificationSessionsTable, usersTable } from "@workspace/db";
import smsRouter from "../src/routes/sms.js";
import { runSmsForwardingProbe } from "../src/lib/sms-probe.js";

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
// 6. (선택) 운영 webhook 엔드포인트 직접 프로브
//    PROD_DEVICE_ID + PROD_DEVICE_SECRET 환경변수가 설정된 경우에만 실행.
//    운영 DB에 등록된 기기 secret으로 서명해 200이 오는지 확인하고,
//    잘못된 서명이 401로 거부되는지도 확인한다.
// ---------------------------------------------------------------------------
async function verifyProdEndpoint(): Promise<void> {
  console.log("=== 6. 운영 webhook 엔드포인트 프로브 ===");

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
async function main(): Promise<void> {
  console.log(`SMS 전달 무결성 검증 (WEBHOOK_URL=${WEBHOOK_URL})\n`);
  try {
    buildOrLocateApk();
    inspectDex();
    await verifyWebhookAuth();
    await verifyOtpRoundTrip();
    await verifyMultiDeviceAndSessionIsolation();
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
