/**
 * verifyIdCard PIN 키패드 구조 진단
 * 실행: cd artifacts/api-server && timeout 180 npx tsx --tsconfig tsconfig.json src/_diag_pin.ts
 */
import "./lib/socks-override";
import { chromium, type Page, type BrowserContext, type Frame } from "playwright";
import { mkdirSync, existsSync, rmSync } from "fs";
import { homedir } from "os";
import { join } from "path";
import { ensureVirtualDisplay } from "./lib/browser-pool";

const GOVKR_URL = "https://www.gov.kr/main?a=AA090UserJuminIsCertApp&img=031#noaction";
const profileDir = process.env.FINAUTH_PROFILE_DIR ?? join(homedir(), "govkr-finauth");
const PIN = process.env.FINAUTH_PIN ?? "";

async function sleep(ms: number) { return new Promise(r => setTimeout(r, ms)); }

async function openBrowser(): Promise<{ page: Page; ctx: BrowserContext }> {
  mkdirSync(profileDir, { recursive: true });
  const lock = join(profileDir, "SingletonLock");
  if (existsSync(lock)) rmSync(lock, { force: true });

  const { execSync } = await import("child_process");
  const chromiumPath = (() => {
    try { return execSync("which chromium", { encoding: "utf8" }).trim(); } catch { return "chromium"; }
  })();

  const proxyLocal = process.env.SOCKS5_LOCAL_PORT
    ? `http://127.0.0.1:${process.env.SOCKS5_LOCAL_PORT}`
    : undefined;

  const ctx = await chromium.launchPersistentContext(profileDir, {
    headless: false,
    executablePath: chromiumPath,
    args: [
      "--no-sandbox", "--disable-setuid-sandbox", "--disable-dev-shm-usage",
      "--disable-popup-blocking",
      ...(proxyLocal ? [`--proxy-server=${proxyLocal}`] : []),
    ],
    env: { ...process.env },
    viewport: { width: 1280, height: 900 },
  });

  const page = ctx.pages()[0] ?? await ctx.newPage();
  return { page, ctx };
}

/** Frame의 실제 DOM 구조 덤프 */
async function dumpFrameElements(frame: Frame, label: string) {
  try {
    const info = await frame.evaluate(() => {
      const result: Record<string, unknown> = {};
      // 1) 전체 visible 요소 중 숫자 포함하는 것들
      const candidates: Array<{tag: string; text: string; class: string; role: string}> = [];
      for (const el of document.querySelectorAll("button, td, li, a, span, div, [role='button']")) {
        const text = (el.textContent ?? "").trim();
        if (text.length <= 3 && /[0-9]/.test(text)) {
          const rect = el.getBoundingClientRect();
          if (rect.width > 0 && rect.height > 0) {
            candidates.push({
              tag: el.tagName,
              text,
              class: ((el as HTMLElement).className ?? "").slice(0, 40),
              role: el.getAttribute("role") ?? "",
            });
          }
        }
      }
      result["digitCandidates"] = candidates.slice(0, 15);
      result["totalButtons"] = document.querySelectorAll("button").length;
      result["totalTd"] = document.querySelectorAll("td").length;
      // 2) body 텍스트 처음 200자
      result["bodyText"] = (document.body?.textContent ?? "").replace(/\s+/g, " ").trim().slice(0, 200);
      return result;
    });
    console.log(`\n[DOM at ${label}]`);
    console.log("  digitCandidates:", JSON.stringify(info["digitCandidates"]));
    console.log("  totalButtons:", info["totalButtons"], " totalTd:", info["totalTd"]);
    console.log("  bodyText:", info["bodyText"]);
  } catch (e) {
    console.log(`  DOM dump 실패: ${e}`);
  }
}

async function main() {
  if (!PIN) { console.error("FINAUTH_PIN 미설정"); process.exit(1); }
  console.log("PIN =", PIN);

  await ensureVirtualDisplay();
  const { page, ctx } = await openBrowser();

  try {
    console.log("\n[1] gov.kr 접속");
    await page.goto(GOVKR_URL, { waitUntil: "domcontentloaded", timeout: 45_000 });
    await sleep(1500);

    await page.getByRole("button", { name: "인증서 인증하고 진위 확인하기" }).click();
    await sleep(800);
    await page.getByRole("link", { name: "금융인증서" }).click();
    await sleep(600);
    await page.getByRole("link", { name: "개인용" }).click();
    console.log("  개인용 클릭 완료");

    console.log("\n[2] page.frames() 목록");
    const frames = page.frames();
    for (const f of frames) {
      console.log(`  url=${f.url().slice(0, 80)}`);
    }

    // fincert.html 프레임 찾기
    await sleep(15_000); // 로딩 대기
    console.log("\n[3] 15s 후 frames 목록");
    const frames2 = page.frames();
    let yeskeyFrame: Frame | undefined;
    for (const f of frames2) {
      const url = f.url();
      console.log(`  url=${url.slice(0, 80)}`);
      if (url.includes("yeskey.or.kr") && url.includes("fincert") && !url.includes("/corp/")) {
        yeskeyFrame = f;
      }
    }

    if (!yeskeyFrame) {
      console.log("\n[!] YESKEY frame 없음 — 스크린샷 저장");
      await page.screenshot({ path: "/tmp/diag_no_frame.png" });
      return;
    }

    console.log(`\n[4] YESKEY frame 발견: ${yeskeyFrame.url().slice(0, 80)}`);
    await dumpFrameElements(yeskeyFrame, "YESKEY frame 진입 후");

    // 6. PIN 직접 클릭 테스트
    console.log(`\n[5] PIN 클릭 테스트 (PIN=${PIN})`);
    let allOk = true;
    for (const digit of PIN) {
      // DOM 방식으로 직접 찾기
      const digitInfo = await yeskeyFrame.evaluate((d) => {
        for (const sel of ["button", "td", "li", "a", "span", "[role='button']"]) {
          for (const el of document.querySelectorAll<HTMLElement>(sel)) {
            const text = (el.textContent ?? "").trim();
            if (text === d) {
              const rect = el.getBoundingClientRect();
              if (rect.width > 0) {
                return { tag: el.tagName, text, class: (el.className ?? "").slice(0, 30) };
              }
            }
          }
        }
        return null;
      }, digit);

      if (!digitInfo) {
        console.log(`  '${digit}' — DOM에서 못 찾음`);
        allOk = false;
        continue;
      }
      console.log(`  '${digit}' — found: tag=${digitInfo.tag} class=${digitInfo.class}`);

      // Playwright locator로 클릭 시도
      const selToTry = [
        `${digitInfo.tag.toLowerCase()}:text-is("${digit}")`,
        `${digitInfo.tag.toLowerCase()}`,
      ];
      let clicked = false;
      for (const sel of selToTry) {
        try {
          const el = yeskeyFrame.locator(sel).filter({ hasText: new RegExp(`^\\s*${digit}\\s*$`) }).first();
          await el.waitFor({ state: "visible", timeout: 2_000 });
          await el.click();
          console.log(`    → 클릭 성공 via "${sel}"`);
          clicked = true;
          break;
        } catch { /* try next */ }
      }
      if (!clicked) {
        // evaluate 직접 클릭
        const clicked2 = await yeskeyFrame.evaluate((d) => {
          for (const sel of ["button", "td", "li", "a", "span", "[role='button']"]) {
            for (const el of document.querySelectorAll<HTMLElement>(sel)) {
              if ((el.textContent ?? "").trim() === d) {
                const rect = el.getBoundingClientRect();
                if (rect.width > 0) { el.click(); return true; }
              }
            }
          }
          return false;
        }, digit);
        console.log(`    → evaluate click: ${clicked2}`);
      }
      await sleep(300);
    }

    await sleep(2000);
    await page.screenshot({ path: "/tmp/diag_pin_result.png" });
    console.log("\n  스크린샷 저장: /tmp/diag_pin_result.png");
    console.log(allOk ? "\n✅ 모든 숫자 발견" : "\n⚠️ 일부 숫자 못 찾음");
  } catch (e) {
    console.error("\n❌ 에러:", e);
    await page.screenshot({ path: "/tmp/diag_pin_error.png" }).catch(() => {});
  } finally {
    await ctx.close().catch(() => {});
  }
}

main().catch(console.error);
