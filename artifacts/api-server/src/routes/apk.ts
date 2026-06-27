/**
 * GET /v1/sms-receiver.apk  — SMS Receiver APK 다운로드 (인증 불필요, 공개)
 *
 * APK 파일은 artifacts/sms-receiver/sms-receiver.apk 에 위치해야 함.
 * EAS Build 후 해당 경로에 파일을 복사하거나 symlink를 걸면 됨.
 */

import { Router } from "express";
import path from "path";
import fs from "fs";

const router = Router();

const APK_PATH = path.resolve(
  process.cwd(),
  "..",
  "sms-receiver",
  "sms-receiver.apk",
);

router.get("/v1/sms-receiver.apk", (_req, res) => {
  if (!fs.existsSync(APK_PATH)) {
    res.status(404).json({
      error: "APK not built yet",
      hint: "cd artifacts/sms-receiver && eas build --platform android --profile preview",
    });
    return;
  }

  const stat = fs.statSync(APK_PATH);
  res.setHeader("Content-Type", "application/vnd.android.package-archive");
  res.setHeader("Content-Disposition", 'attachment; filename="sms-receiver.apk"');
  res.setHeader("Content-Length", stat.size.toString());
  fs.createReadStream(APK_PATH).pipe(res);
});

export default router;
