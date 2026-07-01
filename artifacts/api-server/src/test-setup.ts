/**
 * 금융인증서 등록 인터랙티브 스크립트
 * setupRequest() → OTP stdin 대기 → setupConfirm() → PIN OCR 자동 입력
 *
 * 실행 방법 (VNC에서 브라우저 확인 가능):
 *   DISPLAY=:0 FINAUTH_PHONE=01044309113 FINAUTH_BIRTHDATE=19900101 FINAUTH_NAME=홍길동 \
 *   npx tsx src/test-setup.ts
 *
 * OTP를 환경변수로 미리 지정하면 stdin 없이 자동 진행:
 *   FINAUTH_OTP=123456 ...
 */
import "./lib/socks-override";
import { setupRequest, setupConfirm } from "./lib/id-card-automation";
import * as readline from "readline";

function askOtp(): Promise<string> {
  // 환경변수로 미리 지정된 OTP가 있으면 바로 사용
  const envOtp = process.env.FINAUTH_OTP?.trim();
  if (envOtp) {
    console.log(`▶ 환경변수 FINAUTH_OTP 사용: ${envOtp}`);
    return Promise.resolve(envOtp);
  }
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  return new Promise((resolve) => {
    rl.question("\n▶ 문자로 받은 6자리 OTP를 입력하세요: ", (ans) => {
      rl.close();
      resolve(ans.trim());
    });
  });
}

console.log("=== 금융인증서 등록 시작 ===");
console.log("① gov.kr 접속 → YESKEY 열기 → 전화번호/생년월일/이름 입력 → 문자인증 클릭");
try {
  await setupRequest();
  console.log("✅ SMS 발송 완료!");
} catch (e: unknown) {
  const err = e as { message?: string; code?: string };
  if (err.code === "SETUP_IN_PROGRESS") {
    console.log("ℹ️  이미 진행 중인 세션 있음 — OTP 입력으로 진행");
  } else {
    console.error("❌ setupRequest 실패:", err.code, err.message);
    process.exit(1);
  }
}

const otp = await askOtp();
if (!/^\d{6}$/.test(otp)) {
  console.error("❌ OTP는 6자리 숫자여야 합니다:", otp);
  process.exit(1);
}

console.log(`\n② OTP "${otp}" 입력 → PIN 키패드 OCR 자동 입력`);
try {
  await setupConfirm(otp);
  console.log("✅ 금융인증서 등록 완료! 이제 verifyIdCard() 사용 가능합니다.");
} catch (e: unknown) {
  const err = e as { message?: string; code?: string; stack?: string };
  console.error("❌ setupConfirm 실패:", err.code, err.message);
  console.error(err.stack?.split("\n").slice(0, 8).join("\n"));
  process.exit(1);
}
