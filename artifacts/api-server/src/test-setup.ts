/**
 * setupConfirm() 직접 호출 — OTP 입력 + PIN 설정
 * 사용법: OTP=123456 pnpm exec tsx src/test-setup.ts
 */
import "./lib/socks-override";
import { setupConfirm } from "./lib/id-card-automation";

const otp = process.env["OTP"];
if (!otp || !/^\d{6}$/.test(otp)) {
  console.error("사용법: OTP=123456 pnpm exec tsx src/test-setup.ts");
  process.exit(1);
}

console.log(`setupConfirm("${otp}") 호출 중...`);
try {
  await setupConfirm(otp);
  console.log("[SUCCESS] 금융인증서 등록 완료!");
} catch (e: unknown) {
  const err = e as { message?: string; code?: string; stack?: string };
  console.log("[ERROR]", err.code, err.message);
  console.log(err.stack?.split("\n").slice(0, 5).join("\n"));
}
