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
 *  5. (선택) PROD_DEVICE_ID + PROD_DEVICE_SECRET 환경변수가 설정돼 있으면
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
// 5. (선택) 운영 webhook 엔드포인트 직접 프로브
//    PROD_DEVICE_ID + PROD_DEVICE_SECRET 환경변수가 설정된 경우에만 실행.
//    운영 DB에 등록된 기기 secret으로 서명해 200이 오는지 확인하고,
//    잘못된 서명이 401로 거부되는지도 확인한다.
// ---------------------------------------------------------------------------
async function verifyProdEndpoint(): Promise<void> {
  console.log("=== 5. 운영 webhook 엔드포인트 프로브 ===");

  if (!PROD_DEVICE_ID || !PROD_DEVICE_SECRET) {
    console.log("  ℹ  PROD_DEVICE_ID / PROD_DEVICE_SECRET 미설정 — 건너뜀");
    console.log(
      "  ℹ  운영 배포 후 확인하려면 환경변수를 설정해 스크립트를 재실행하세요.\n" +
        "     PROD_DEVICE_ID=<uuid> PROD_DEVICE_SECRET=<secret> pnpm --filter @workspace/api-server run verify:sms",
    );
    return;
  }

  const payload = JSON.stringify({
    from: "01000000000",
    body: "[verify-harness] prod probe — no matching session",
    receivedAt: Date.now(),
  });
  const goodSig =
    "sha256=" +
    crypto.createHmac("sha256", PROD_DEVICE_SECRET).update(payload).digest("hex");

  let okStatus: number;
  try {
    const okRes = await fetch(PROD_WEBHOOK_URL, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Signature": goodSig,
        "X-Device-Id": PROD_DEVICE_ID,
      },
      body: payload,
    });
    okStatus = okRes.status;
  } catch (e) {
    fail(
      `운영 엔드포인트 도달 불가 (${PROD_WEBHOOK_URL}): ${e instanceof Error ? e.message : String(e)}`,
    );
    return;
  }

  if (okStatus === 200) {
    pass(`운영 엔드포인트 유효 서명 → HTTP 200 (인증 통과)`);
  } else if (okStatus === 401) {
    fail(
      `운영 엔드포인트가 유효 서명임에도 401 반환 — ` +
        `운영 DB에 PROD_DEVICE_ID(${PROD_DEVICE_ID})의 활성 기기 행이 없거나 ` +
        `secret이 일치하지 않습니다. admin 콘솔에서 기기를 등록/확인하세요.`,
    );
  } else {
    fail(`운영 엔드포인트에서 예상치 못한 HTTP ${okStatus} (200 기대)`);
  }

  // 잘못된 서명 거부도 확인
  const badPayload = JSON.stringify({
    from: "01000000000",
    body: "[verify-harness] bad-sig probe",
    receivedAt: Date.now(),
  });
  let badStatus: number;
  try {
    const badRes = await fetch(PROD_WEBHOOK_URL, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Signature": "sha256=" + "0".repeat(64),
        "X-Device-Id": PROD_DEVICE_ID,
      },
      body: badPayload,
    });
    badStatus = badRes.status;
  } catch (e) {
    fail(`운영 잘못된-서명 프로브 요청 실패: ${e instanceof Error ? e.message : String(e)}`);
    return;
  }

  if (badStatus === 401) {
    pass("운영 엔드포인트 잘못된 서명 → HTTP 401 (올바르게 거부)");
  } else {
    fail(`운영 엔드포인트 잘못된 서명에 대해 HTTP ${badStatus} (401 기대)`);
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
