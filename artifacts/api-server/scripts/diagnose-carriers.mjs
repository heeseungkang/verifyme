import { Server } from 'proxy-chain';
import { chromium } from 'playwright';
import { writeFileSync, mkdirSync } from 'fs';

const SOCKS5_PROXY_URL = process.env.SOCKS5_PROXY_URL;
const OUT = 'scripts/shots';
mkdirSync(OUT, { recursive: true });

async function analyzePage(browser, proxyUrl, url, label) {
  const ctxOpts = proxyUrl ? { proxy: { server: proxyUrl } } : {};
  const context = await browser.newContext(ctxOpts);
  const page = await context.newPage();
  try {
    console.log(`\n========== ${label} ==========`);
    console.log('URL:', url);
    await page.goto(url, { timeout: 50_000, waitUntil: 'domcontentloaded' });
    await page.waitForTimeout(4_000);
    console.log('Final URL:', page.url());
    console.log('Title:', await page.title());

    const inputs = await page.evaluate(() => {
      return Array.from(document.querySelectorAll('input, select, textarea, button')).map(el => ({
        tag: el.tagName,
        type: el.getAttribute('type'),
        name: el.getAttribute('name'),
        id: el.getAttribute('id'),
        placeholder: el.getAttribute('placeholder'),
        cls: (el.getAttribute('class') || '').slice(0, 100),
        text: el.tagName === 'BUTTON' ? el.textContent?.trim().slice(0, 40) : undefined,
        visible: el.offsetParent !== null || el.closest('body') !== null,
      }));
    });
    console.log('Form elements:', JSON.stringify(inputs, null, 2));

    const shot = `${OUT}/${label}.jpg`;
    await page.screenshot({ path: shot, type: 'jpeg', quality: 70, fullPage: true });
    console.log('Screenshot:', shot);
  } catch (e) {
    console.error(`${label} ERROR:`, e.message);
  } finally {
    await context.close();
  }
}

async function main() {
  let localProxy = undefined;
  let server;
  if (SOCKS5_PROXY_URL) {
    server = new Server({ port: 0, host: '127.0.0.1', prepareRequestFunction: () => ({ upstreamProxyUrl: SOCKS5_PROXY_URL }) });
    await server.listen();
    localProxy = `http://127.0.0.1:${server.port}`;
    console.log('Local proxy started:', localProxy);
  } else {
    console.warn('No SOCKS5_PROXY_URL — direct connection');
  }

  const browser = await chromium.launch({ headless: true, args: ['--no-sandbox'] });
  try {
    await analyzePage(browser, localProxy, 'https://accounts.kt.com/identify/personal', 'kt_portal');
    await analyzePage(browser, localProxy, 'https://www.lguplus.com/membership/id-cert', 'lgu_portal');
  } finally {
    await browser.close();
    if (server) await server.close();
  }
}

main().catch(e => { console.error('FATAL:', e); process.exit(1); });
