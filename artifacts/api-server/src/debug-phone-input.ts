/**
 * 휴대폰번호 입력 디버그 스크립트
 * DISPLAY=:1 로 실행 → VNC에서 직접 확인 가능
 *
 * 실행: DISPLAY=:1 FINAUTH_PHONE=01044309113 npx tsx src/debug-phone-input.ts
 */
import "./lib/socks-override";
import { chromium } from "playwright";
import { execSync } from "child_process";
import { join } from "path";
import { homedir } from "os";
import { mkdirSync, cpSync, existsSync } from "fs";

const SRC_PROFILE = process.env.FINAUTH_PROFILE_DIR ?? join(homedir(), "govkr-finauth");
// API 서버와 프로필 잠금 충돌 방지 — 임시 복사본 사용
const PROFILE_DIR = "/tmp/govkr-finauth-debug";
const PHONE       = (process.env.FINAUTH_PHONE ?? "01044309113").replace(/-/g, "");
const GOVKR_URL   = "https://www.gov.kr/main?a=AA090UserJuminIsCertApp&img=031";

const LAUNCH_ARGS = [
  "--no-sandbox", "--disable-setuid-sandbox", "--disable-dev-shm-usage",
  "--disable-gpu", "--disable-extensions", "--no-first-run",
  "--no-default-browser-check", "--disable-web-security",
  "--disable-blink-features=AutomationControlled", "--disable-infobars",
  "--disable-popup-blocking",
  "--webrtc-ip-handling-policy=disable_non_proxied_udp",
];

function findChromium(): string {
  try { return execSync("which chromium", { encoding: "utf8" }).trim(); } catch { return "chromium"; }
}

async function nativeInput(frame: import("playwright").Frame, selector: string, text: string): Promise<void> {
  await frame.evaluate(({ sel, val }: { sel: string; val: string }) => {
    const el = document.querySelector(sel) as HTMLInputElement | null;
    if (!el) throw new Error("element not found: " + sel);
    el.focus();
    // React 제어 컴포넌트 — nativeInputValueSetter 로 값을 주입한 후 input+change 이벤트 발생
    const nativeSetter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value")?.set;
    nativeSetter?.call(el, val);
    el.dispatchEvent(new Event("input",  { bubbles: true }));
    el.dispatchEvent(new Event("change", { bubbles: true }));
  }, { sel: selector, val: text });
}

async function main() {
  console.log(`\n=== 휴대폰번호 입력 디버그 ===`);
  console.log(`DISPLAY: ${process.env.DISPLAY ?? "(없음)"}`);
  console.log(`프로필: ${PROFILE_DIR}`);
  console.log(`전화번호: ${PHONE.slice(0, 3)}****\n`);

  const screenshotDir = "/tmp/debug-phone";
  mkdirSync(screenshotDir, { recursive: true });

  // 원본 프로필 → 임시 복사 (API 서버 잠금 충돌 방지)
  if (existsSync(SRC_PROFILE)) {
    console.log(`   프로필 복사: ${SRC_PROFILE} → ${PROFILE_DIR}`);
    mkdirSync(PROFILE_DIR, { recursive: true });
    cpSync(SRC_PROFILE, PROFILE_DIR, { recursive: true, force: true });
    // SingletonLock 제거 (복사된 잠금 파일 무효화)
    try { require("fs").unlinkSync(`${PROFILE_DIR}/SingletonLock`); } catch { /* 없으면 무시 */ }
  } else {
    console.log("   신규 프로필로 시작 (기존 프로필 없음)");
    mkdirSync(PROFILE_DIR, { recursive: true });
  }

  const ctx = await chromium.launchPersistentContext(PROFILE_DIR, {
    executablePath: findChromium(),
    headless: false,
    args: LAUNCH_ARGS,
    viewport: { width: 1280, height: 800 },
    ignoreHTTPSErrors: true,
  });

  const page = ctx.pages()[0] ?? await ctx.newPage();

  try {
    // ── 1. gov.kr 진입 ─────────────────────────────────────────────
    console.log("① gov.kr 접속...");
    await page.goto(GOVKR_URL, { waitUntil: "domcontentloaded", timeout: 45_000 });
    await page.waitForTimeout(1_500);
    await page.screenshot({ path: `${screenshotDir}/01-govkr.png` });
    console.log(`   스크린샷: ${screenshotDir}/01-govkr.png`);

    // ── 2. 인증서 인증하고 진위 확인하기 클릭 ───────────────────────
    console.log("② 인증서 인증하고 진위 확인하기 클릭...");
    await page.getByRole("button", { name: "인증서 인증하고 진위 확인하기" }).click();
    await page.waitForTimeout(1_000);

    // ── 3. 금융인증서 클릭 ─────────────────────────────────────────
    console.log("③ 금융인증서 클릭...");
    await page.getByRole("link", { name: "금융인증서" }).click();
    await page.waitForTimeout(800);

    // ── 4. 개인용 클릭 ─────────────────────────────────────────────
    const preClickUrls = new Set(page.frames().map((f) => f.url()));
    console.log("④ 개인용 클릭...");
    await page.getByRole("link", { name: "개인용" }).click();
    await page.waitForTimeout(2_000);

    // ── 5. YESKEY frame 탐색 ───────────────────────────────────────
    console.log("⑤ YESKEY frame 탐색...");
    const isPersonalYeskey = (url: string) =>
      url.includes("yeskey.or.kr") && url.includes("fincert") && !url.includes("/corp/");

    let frame: import("playwright").Frame | null = null;
    const deadline = Date.now() + 30_000;
    while (Date.now() < deadline && !frame) {
      const found = page.frames().find((f) => {
        const url = f.url();
        return isPersonalYeskey(url) && !preClickUrls.has(url);
      }) ?? page.frames().find((f) => isPersonalYeskey(f.url()));
      if (found) { frame = found; break; }
      await page.waitForTimeout(600);
    }
    if (!frame) throw new Error("YESKEY frame을 찾지 못했습니다");
    console.log(`   frame URL: ${frame.url()}`);

    // UI 준비 대기 (최대 20초)
    let uiReady = false;
    const uiDeadline = Date.now() + 20_000;
    while (Date.now() < uiDeadline) {
      try {
        const cnt = await frame.evaluate(() =>
          document.querySelectorAll("input:not([type=hidden])").length
        );
        if (cnt > 0) { uiReady = true; break; }
      } catch { /* not yet */ }
      await page.waitForTimeout(500);
    }
    console.log(`   UI 준비: ${uiReady}`);

    await page.screenshot({ path: `${screenshotDir}/02-yeskey.png` });
    console.log(`   스크린샷: ${screenshotDir}/02-yeskey.png`);

    // ── 6. 프레임 내 input 목록 전체 출력 ─────────────────────────
    const inputs = await frame.evaluate(() =>
      Array.from(document.querySelectorAll("input")).map((el) => ({
        id:          el.id,
        name:        (el as HTMLInputElement).name,
        type:        (el as HTMLInputElement).type,
        placeholder: (el as HTMLInputElement).placeholder,
        maxlength:   (el as HTMLInputElement).maxLength,
        className:   el.className,
        visible:     (el as HTMLElement).offsetParent !== null,
      }))
    );
    console.log("\n⑥ 프레임 내 input 목록:");
    inputs.forEach((inp, i) => console.log(`   [${i}]`, JSON.stringify(inp)));

    // ── 7. 전화번호 input 찾기 ─────────────────────────────────────
    const PHONE_SELECTORS = [
      'input[placeholder*="010"]',
      'input[placeholder*="휴대폰"]',
      'input[placeholder*="핸드폰"]',
      'input[placeholder*="휴대전화"]',
      'input[name*="phone"]', 'input[name*="Phone"]',
      'input[name*="mobile"]', 'input[name*="Mobile"]',
      'input[type="tel"]:not([placeholder*="1900"]):not([placeholder*="년"])',
      'input[maxlength="11"]', 'input[maxlength="13"]',
      'input[type="tel"]',
    ];

    let phoneSelector: string | null = null;
    for (const sel of PHONE_SELECTORS) {
      try {
        const el = frame.locator(sel).first();
        await el.waitFor({ state: "visible", timeout: 2_000 });
        phoneSelector = sel;
        console.log(`\n⑦ 전화번호 input 발견: ${sel}`);
        break;
      } catch { /* 다음 */ }
    }
    if (!phoneSelector) {
      console.error("⑦ 전화번호 input을 찾지 못했습니다!");
      await page.screenshot({ path: `${screenshotDir}/03-no-phone-input.png` });
      return;
    }

    // ── 8. 방법 A: pressSequentially ─────────────────────────────
    console.log("\n⑧ [방법 A] click + pressSequentially...");
    const phoneEl = frame.locator(phoneSelector).first();
    await phoneEl.click();
    await page.waitForTimeout(300);
    await phoneEl.pressSequentially(PHONE, { delay: 60 });
    await page.waitForTimeout(500);

    const valA = await phoneEl.inputValue().catch(() => "");
    console.log(`   입력 후 값: "${valA}"`);
    await page.screenshot({ path: `${screenshotDir}/04-after-pressSeq.png` });
    console.log(`   스크린샷: ${screenshotDir}/04-after-pressSeq.png`);

    if (valA.replace(/-/g, "").replace(/\s/g, "") === PHONE) {
      console.log("   ✅ 방법 A 성공!");
    } else {
      // ── 방법 B: fill() ──────────────────────────────────────────
      console.log("\n   [방법 B] clear + fill()...");
      await phoneEl.fill("");
      await page.waitForTimeout(200);
      await phoneEl.fill(PHONE);
      await page.waitForTimeout(500);
      const valB = await phoneEl.inputValue().catch(() => "");
      console.log(`   입력 후 값: "${valB}"`);
      await page.screenshot({ path: `${screenshotDir}/05-after-fill.png` });

      if (valB.replace(/-/g, "").replace(/\s/g, "") === PHONE) {
        console.log("   ✅ 방법 B 성공!");
      } else {
        // ── 방법 C: React nativeInputValueSetter ──────────────────
        console.log("\n   [방법 C] React nativeInputValueSetter + input 이벤트...");
        await phoneEl.fill("");
        await page.waitForTimeout(200);
        await nativeInput(frame, phoneSelector, PHONE);
        await page.waitForTimeout(500);
        const valC = await phoneEl.inputValue().catch(() => "");
        console.log(`   입력 후 값: "${valC}"`);
        await page.screenshot({ path: `${screenshotDir}/06-after-native.png` });

        if (valC.replace(/-/g, "").replace(/\s/g, "") === PHONE) {
          console.log("   ✅ 방법 C 성공!");
        } else {
          // ── 방법 D: 한 글자씩 + keydown/keyup ──────────────────
          console.log("\n   [방법 D] 한 글자씩 keyboard events...");
          await phoneEl.click();
          await page.keyboard.down("Control");
          await page.keyboard.press("a");
          await page.keyboard.up("Control");
          await page.keyboard.press("Delete");
          await page.waitForTimeout(200);
          for (const ch of PHONE) {
            await frame.evaluate((c: string) => {
              const el = document.activeElement as HTMLInputElement;
              if (!el) return;
              el.dispatchEvent(new KeyboardEvent("keydown",  { key: c, code: `Digit${c}`, bubbles: true }));
              el.dispatchEvent(new KeyboardEvent("keypress", { key: c, code: `Digit${c}`, bubbles: true }));
              const nativeSetter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value")?.set;
              nativeSetter?.call(el, el.value + c);
              el.dispatchEvent(new Event("input",  { bubbles: true }));
              el.dispatchEvent(new KeyboardEvent("keyup",    { key: c, code: `Digit${c}`, bubbles: true }));
            }, ch);
            await page.waitForTimeout(60);
          }
          await page.waitForTimeout(500);
          const valD = await phoneEl.inputValue().catch(() => "");
          console.log(`   입력 후 값: "${valD}"`);
          await page.screenshot({ path: `${screenshotDir}/07-after-keyevents.png` });
          console.log(valD ? "   ✅ 방법 D 성공!" : "   ❌ 방법 D도 실패");
        }
      }
    }

    console.log("\n✅ 디버그 완료. 브라우저는 VNC에서 직접 확인하세요.");
    console.log("   스크린샷 모음:", screenshotDir);
    // 브라우저 유지 (VNC에서 직접 확인 가능하도록)
    await new Promise((res) => setTimeout(res, 120_000));

  } catch (e) {
    console.error("❌ 오류:", e);
    await page.screenshot({ path: `${screenshotDir}/error.png` }).catch(() => {});
  } finally {
    await ctx.close().catch(() => {});
  }
}

main().catch(console.error);
