/**
 * verifyIdCard 직접 호출 테스트 (HTTP/API키 우회)
 * 강희승 / 760201-1038038 / 발급일자 20090409
 * PIN 은 FINAUTH_PIN 환경변수에서 읽음.
 */
import "./lib/socks-override";
import { verifyIdCard } from "./lib/id-card-automation";

const t0 = Date.now();
console.log("=== verifyIdCard 직접 테스트 시작 ===");
console.log(`DISPLAY: ${process.env.DISPLAY ?? "(none)"}  PIN set: ${!!process.env.FINAUTH_PIN}`);

try {
  const result = await verifyIdCard(
    { name: "강희승", rrnFront: "760201", rrnBack: "1038038", issueDate: "20090409" },
    (step) => console.log(`  [+${((Date.now() - t0) / 1000).toFixed(1)}s] step: ${step}`),
  );
  console.log(`\n✅ 완료 (${((Date.now() - t0) / 1000).toFixed(1)}s)`, JSON.stringify(result));
} catch (e: unknown) {
  const err = e as { message?: string; code?: string; stack?: string };
  console.error(`\n❌ 실패 (${((Date.now() - t0) / 1000).toFixed(1)}s):`, err.code, err.message);
  console.error(err.stack?.split("\n").slice(0, 6).join("\n"));
  process.exit(1);
}
process.exit(0);
