/**
 * 금융인증서 브라우저 프로필 백업/복원 — GCS (Replit Object Storage)
 *
 * 컨테이너 재시작 대비:
 *   - 서버 시작 → restoreProfileFromStorage() → GCS에서 tar.gz 다운로드 후 해제
 *   - setup confirm 완료 → backupProfileToStorage() → tar.gz 압축 후 GCS 업로드
 */

import { Storage } from "@google-cloud/storage";
import { execFile } from "child_process";
import { promisify } from "util";
import { mkdirSync, existsSync } from "fs";
import { readFile, writeFile, rm } from "fs/promises";
import { dirname, basename } from "path";
import { logger } from "./logger";

const execFileAsync = promisify(execFile);

const SIDECAR = "http://127.0.0.1:1106";
const PROFILE_OBJECT_KEY = "finauth-profile/govkr-finauth.tar.gz";
const TAR_TMP_PATH        = "/tmp/govkr-finauth-backup.tar.gz";

function getBucketId(): string {
  const id = process.env.DEFAULT_OBJECT_STORAGE_BUCKET_ID;
  if (!id) {
    throw new Error(
      "DEFAULT_OBJECT_STORAGE_BUCKET_ID not set — Object Storage (App Storage)가 프로비저닝되지 않았습니다. " +
      "에이전트에서 setupObjectStorage()를 실행하거나 Replit Object Storage 탭에서 설정하세요."
    );
  }
  return id;
}

function makeStorage(): Storage {
  return new Storage({
    credentials: {
      audience:            "replit",
      subject_token_type:  "access_token",
      token_url:           `${SIDECAR}/token`,
      type:                "external_account",
      credential_source: {
        url:    `${SIDECAR}/credential`,
        format: { type: "json", subject_token_field_name: "access_token" },
      },
      universe_domain: "googleapis.com",
    } as NonNullable<ConstructorParameters<typeof Storage>[0]>["credentials"],
    projectId: "",
  });
}

// ---------------------------------------------------------------------------
// 백업 — setup 완료 후 호출
// ---------------------------------------------------------------------------
export async function backupProfileToStorage(profileDir: string): Promise<void> {
  if (!existsSync(profileDir)) {
    logger.warn({ profileDir }, "backupProfileToStorage: 프로필 디렉터리 없음, 건너뜀");
    return;
  }

  logger.info({ profileDir, key: PROFILE_OBJECT_KEY }, "금융인증서 프로필 백업 시작");

  await execFileAsync("tar", [
    "-czf", TAR_TMP_PATH,
    "-C",   dirname(profileDir),
    basename(profileDir),
  ]);

  const buf = await readFile(TAR_TMP_PATH);
  await rm(TAR_TMP_PATH, { force: true });

  const storage = makeStorage();
  await storage.bucket(getBucketId()).file(PROFILE_OBJECT_KEY).save(buf, {
    contentType: "application/gzip",
    resumable:   false,
  });

  logger.info(
    { profileDir, key: PROFILE_OBJECT_KEY, sizeKb: Math.round(buf.length / 1024) },
    "금융인증서 프로필 백업 완료",
  );
}

// ---------------------------------------------------------------------------
// 복원 — 서버 시작 시 호출
// ---------------------------------------------------------------------------
export async function restoreProfileFromStorage(profileDir: string): Promise<boolean> {
  logger.info({ profileDir, key: PROFILE_OBJECT_KEY }, "금융인증서 프로필 복원 시도");

  const storage = makeStorage();
  const file = storage.bucket(getBucketId()).file(PROFILE_OBJECT_KEY);

  const [exists] = await file.exists();
  if (!exists) {
    logger.info({ key: PROFILE_OBJECT_KEY }, "저장된 금융인증서 프로필 없음 (setup 필요)");
    return false;
  }

  const [buf] = await file.download();
  mkdirSync(dirname(profileDir), { recursive: true });

  await writeFile(TAR_TMP_PATH, buf);
  await execFileAsync("tar", ["-xzf", TAR_TMP_PATH, "-C", dirname(profileDir)]);
  await rm(TAR_TMP_PATH, { force: true });

  logger.info(
    { profileDir, sizeKb: Math.round(buf.length / 1024) },
    "금융인증서 프로필 복원 완료",
  );
  return true;
}
