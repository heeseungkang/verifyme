import { chromium, type Browser, type BrowserContext, type Page } from "playwright";
import { execSync } from "child_process";
import { logger } from "./logger";
import { buildPlaywrightProxy } from "./proxy";

function findChromiumPath(): string {
  const envPath = process.env.CHROMIUM_PATH || process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH;
  if (envPath) return envPath;
  try {
    return execSync("which chromium", { encoding: "utf8" }).trim();
  } catch {
    return "chromium";
  }
}

const CHROMIUM_PATH = findChromiumPath();

const LAUNCH_ARGS = [
  "--no-sandbox",
  "--disable-setuid-sandbox",
  "--disable-dev-shm-usage",
  "--disable-gpu",
  "--disable-extensions",
  "--disable-background-networking",
  "--no-first-run",
  "--no-default-browser-check",
  "--single-process",
  "--disable-web-security",
];

class BrowserPool {
  private browser: Browser | null = null;

  async getBrowser(): Promise<Browser> {
    if (this.browser && this.browser.isConnected()) {
      return this.browser;
    }

    const proxy = buildPlaywrightProxy();
    logger.info({ chromiumPath: CHROMIUM_PATH, proxy: !!proxy }, "Launching Chromium");

    this.browser = await chromium.launch({
      executablePath: CHROMIUM_PATH,
      headless: true,
      args: LAUNCH_ARGS,
      ...(proxy ? { proxy } : {}),
    });

    this.browser.on("disconnected", () => {
      logger.warn("Chromium disconnected — will relaunch on next request");
      this.browser = null;
    });

    return this.browser;
  }

  async newContext(): Promise<BrowserContext> {
    const browser = await this.getBrowser();
    return browser.newContext({
      userAgent:
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/138.0.0.0 Safari/537.36",
      locale: "ko-KR",
      timezoneId: "Asia/Seoul",
      viewport: { width: 1280, height: 800 },
      ignoreHTTPSErrors: true,
    });
  }

  async newPage(): Promise<{ page: Page; context: BrowserContext }> {
    const context = await this.newContext();
    const page = await context.newPage();
    return { page, context };
  }
}

export const browserPool = new BrowserPool();
