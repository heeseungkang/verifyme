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
 *
 * 실행:
 *   pnpm --filter @workspace/api-server run verify:sms
 *
 * 환경변수:
 *   WEBHOOK_URL       빌드/검증에 사용할 webhook URL (기본: 운영 도메인)
 *   SKIP_APK_BUILD=1  APK를 새로 빌드하지 않고 커밋된 기존 APK를 검사
 *                     (Android SDK가 없는 환경에서 dex/auth 점검만 할 때)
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
import { eq } from "drizzle-orm";
import { db, pool, smsDevicesTable } from "@workspace/db";
import smsRouter from "../src/routes/sms.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
const WORKSPACE_DIR = resolve(__dirname, "../../..");
const DEFAULT_WEBHOOK_URL = "https://api.verify.me.kr/api/v1/sms/webhook";
const WEBHOOK_URL = process.env["WEBHOOK_URL"] ?? DEFAULT_WEBHOOK_URL;
const SKIP_APK_BUILD = process.env["SKIP_APK_BUILD"] === "1";
const APK_PATH = join(WORKSPACE_DIR, "artifacts/sms-receiver/sms-receiver.apk");

let failures = 0;
function pass(msg: string) {
  console.log(`  \u2713 ${msg}`);
}
function fail(msg: string) {
  failures++;
  console.error(`  \u2717 ${msg}`);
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
// 3. 서명/검증 왕복: 유효 서명 → 200, 잘못된 서명 → 401
//    실제 sms 라우트 + app.ts와 동일한 rawBody 미들웨어로 검증한다.
// ---------------------------------------------------------------------------
async function verifyWebhookAuth(): Promise<void> {
  console.log("=== 3. webhook 서명/검증 왕복 ===");

  const app = express();
  // app.ts와 byte-exact 동일: verify 콜백으로 원시 바이트 보존
  app.use(
    express.json({
      verify(req: express.Request, _res, buf) {
        (req as express.Request & { rawBody?: Buffer }).rawBody = buf;
      },
    }),
  );
  app.use("/api", smsRouter);

  const server = app.listen(0);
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
async function main(): Promise<void> {
  console.log(`SMS 전달 무결성 검증 (WEBHOOK_URL=${WEBHOOK_URL})\n`);
  try {
    buildOrLocateApk();
    inspectDex();
    await verifyWebhookAuth();
  } catch (e) {
    if (!(e instanceof Error) || !["apk-missing", "build-failed"].includes(e.message)) {
      fail(`예기치 못한 오류: ${e instanceof Error ? e.message : String(e)}`);
    }
  } finally {
    await pool.end().catch(() => {});
  }

  console.log("");
  if (failures === 0) {
    console.log("\u2705 모든 점검 통과");
    process.exit(0);
  } else {
    console.error(`\u274c ${failures}개 점검 실패`);
    process.exit(1);
  }
}

void main();
