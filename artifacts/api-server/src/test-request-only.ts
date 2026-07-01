/**
 * setupRequest()만 실행하고 결과 출력 후 종료 (OTP 없이)
 * 목적: 전화번호 입력이 정상 동작하는지 VNC에서 확인
 */
import "./lib/socks-override";
import { setupRequest } from "./lib/id-card-automation";

console.log("=== setupRequest 테스트 (OTP 없이) ===");
console.log(`FINAUTH_PHONE    : ${process.env.FINAUTH_PHONE}`);
console.log(`FINAUTH_NAME     : ${process.env.FINAUTH_NAME}`);
console.log(`FINAUTH_BIRTHDATE: ${process.env.FINAUTH_BIRTHDATE}`);
console.log(`DISPLAY          : ${process.env.DISPLAY}`);
console.log("");

try {
  await setupRequest();
  console.log("✅ setupRequest 성공 — SMS OTP 발송됨");
  console.log("   브라우저는 VNC에서 확인 가능 (30초 후 종료)");
  await new Promise((r) => setTimeout(r, 30_000));
} catch (e: unknown) {
  const err = e as { message?: string; code?: string };
  if (err.code === "SETUP_IN_PROGRESS") {
    console.log("ℹ️  이미 진행 중인 세션 — SMS 발송 완료 상태");
  } else {
    console.error("❌ 실패:", err.code, err.message);
    process.exit(1);
  }
}
