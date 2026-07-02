/**
 * 금융인증서 등록 relay 스크립트 (non-interactive)
 * setupRequest() → /tmp/finauth-otp 파일 폴링으로 OTP 수신 → setupConfirm()
 *
 * 외부에서 OTP 주입: echo "XXXXXX" > /tmp/finauth-otp
 */
import "./lib/socks-override";
import { setupRequest, setupConfirm } from "./lib/id-card-automation";
import { readFileSync, existsSync, unlinkSync } from "fs";

const OTP_FILE = "/tmp/finauth-otp";
const TIMEOUT_MS = 5 * 60 * 1000;

async function pollForOtp(): Promise<string> {
  const deadline = Date.now() + TIMEOUT_MS;
  while (Date.now() < deadline) {
    if (existsSync(OTP_FILE)) {
      const otp = readFileSync(OTP_FILE, "utf8").trim();
      try { unlinkSync(OTP_FILE); } catch {}
      if (/^\d{6}$/.test(otp)) {
        console.log(`[relay] OTP 파일에서 읽음: ${otp}`);
        return otp;
      }
      console.warn(`[relay] OTP 형식 오류 (6자리 숫자 아님): "${otp}"`);
    }
    await new Promise((r) => setTimeout(r, 2000));
    process.stdout.write(".");
  }
  throw new Error("OTP 대기 시간 초과 (5분)");
}

console.log("=== 금융인증서 등록 relay 시작 ===");
console.log(`[relay] OTP 주입 경로: echo XXXXXX > ${OTP_FILE}`);

if (existsSync(OTP_FILE)) { try { unlinkSync(OTP_FILE); } catch {} }

console.log("[relay] setupRequest 시작...");
await setupRequest();
console.log("[relay] ✅ SMS 발송 완료 — OTP 대기 중...");

const otp = await pollForOtp();
console.log(`\n[relay] setupConfirm 시작 (OTP=${otp})...`);
await setupConfirm(otp);
console.log("[relay] ✅ 금융인증서 등록 완료! verifyIdCard() 사용 가능");
process.exit(0);
