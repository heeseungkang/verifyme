import { Client } from "@replit/object-storage";
import fs from "fs";

const APK_PATH = "/tmp/sms-apk-build/build/sms-receiver.apk";
const OBJECT_KEY = "apk/sms-receiver.apk";

console.log("Bucket ID 길이:", process.env.DEFAULT_OBJECT_STORAGE_BUCKET_ID?.length);

const bytes = fs.readFileSync(APK_PATH);
console.log("APK 크기:", bytes.length, "bytes");

const client = new Client();
const result = await client.uploadFromBytes(OBJECT_KEY, bytes, {
  contentType: "application/vnd.android.package-archive",
});

if (result.ok) {
  console.log("✅ App Storage 업로드 완료:", OBJECT_KEY);
} else {
  console.error("❌ 업로드 실패:", result.error);
  process.exit(1);
}
