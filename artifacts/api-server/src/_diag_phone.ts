/* eslint-disable */
// 임시 진단 스크립트 — 실행 후 삭제. gov.kr 금융인증서 personal 프레임 내용 추적.
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { browserPool } from "./lib/browser-pool";
import type { Frame, Page } from "playwright";

const GOVKR_URL = "https://www.gov.kr/main?a=AA090UserJuminIsCertApp&img=031#noaction";

function isPersonal(url: string) {
  return url.includes("yeskey.or.kr") && url.includes("fincert") && !url.includes("/corp/");
}

async function dumpFrame(f: Frame, tag: string) {
  try {
    const info = await f.evaluate(() => {
      const inputs = Array.from(document.querySelectorAll("input")).map((el) => ({
        id: el.id, name: (el as HTMLInputElement).name, type: (el as HTMLInputElement).type,
        ph: (el as HTMLInputElement).placeholder, vis: (el as HTMLElement).offsetParent !== null,
      }));
      const iframes = Array.from(document.querySelectorAll("iframe")).map((el) => ({
        title: el.getAttribute("title"), src: (el as HTMLIFrameElement).src?.slice(0, 70),
      }));
      const btns = Array.from(document.querySelectorAll("button, a")).map((el) => (el.textContent || "").trim()).filter(Boolean).slice(0, 20);
      return {
        bodyLen: document.body ? document.body.innerHTML.length : -1,
        text: (document.body?.innerText || "").replace(/\s+/g, " ").slice(0, 300),
        inputs, iframes, btns,
      };
    });
    console.log(`  [${tag}] url=${f.url().slice(0, 85)}`);
    console.log(`        bodyLen=${info.bodyLen} inputs=${info.inputs.length} iframes=${info.iframes.length}`);
    console.log(`        text="${info.text}"`);
    if (info.inputs.length) console.log(`        INPUTS=${JSON.stringify(info.inputs)}`);
    if (info.iframes.length) console.log(`        IFRAMES=${JSON.stringify(info.iframes)}`);
    if (info.btns.length) console.log(`        BTNS=${JSON.stringify(info.btns)}`);
  } catch (e) {
    console.log(`  [${tag}] url=${f.url().slice(0, 85)} <eval failed: ${String(e).slice(0, 80)}>`);
  }
}

async function main() {
  const tmpProfile = mkdtempSync(join(tmpdir(), "finauth-diag-"));
  const { page, context } = await browserPool.newPersistentPage(tmpProfile);
  try {
    await page.goto(GOVKR_URL, { waitUntil: "domcontentloaded", timeout: 45_000 });
    await page.waitForTimeout(1_500);
    await page.getByRole("button", { name: "인증서 인증하고 진위 확인하기" }).click();
    await page.waitForTimeout(1_000);
    await page.getByRole("link", { name: "금융인증서" }).click();
    await page.waitForTimeout(800);
    console.log(">> click 개인용");
    await page.getByRole("link", { name: "개인용" }).click();

    // personal fincert 프레임을 25초간 3초마다 추적
    for (let i = 0; i < 9; i++) {
      await page.waitForTimeout(3_000);
      const personal = page.frames().filter((f) => isPersonal(f.url()));
      console.log(`\n=== t+${(i + 1) * 3}s : personal frames=${personal.length} ===`);
      for (const f of personal) await dumpFrame(f, `p${i}`);
      // personal 프레임의 child frame도 확인
      for (const pf of personal) {
        const children = page.frames().filter((c) => c.parentFrame() === pf);
        for (const c of children) await dumpFrame(c, `p${i}-child`);
      }
    }
  } catch (e) {
    console.error("ERROR:", e);
  } finally {
    await context.close().catch(() => {});
    process.exit(0);
  }
}
main();
