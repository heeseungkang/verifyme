import { chromium, type Browser, type BrowserContext, type Page } from "playwright";
import { execSync } from "child_process";
import { logger } from "./logger";
import { initLocalProxies, getRandomLocalProxy } from "./local-proxy";
import { initSshTunnel, getSshProxy } from "./ssh-tunnel";
import { stealthInitScript } from "./stealth";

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

/**
 * Opt-in flag for routing browser traffic through the Korean SSH SOCKS5 tunnel.
 *
 * Default OFF. The tunnel works (confirmed Korean exit IP) but does NOT defeat
 * LGU+'s reCAPTCHA v3 Enterprise 401 — that rejection is behavioral/fingerprint
 * scoring, not IP geography (see .agents/memory/lgu-recaptcha-wall.md). Leaving it
 * in the default path only adds a ~25s cold-start and a gateway dependency to the
 * currently-working KT/SKT flows, so it is gated off unless explicitly enabled.
 */
const USE_SSH_TUNNEL = process.env.USE_SSH_TUNNEL === "1" || process.env.USE_SSH_TUNNEL === "true";

/**
 * Hosts that must connect DIRECTLY (not through the SOCKS5 proxy).
 *
 * The upstream SOCKS5 proxy returns ERR_TUNNEL_CONNECTION_FAILED for Google's
 * reCAPTCHA endpoints, which silently breaks the invisible-reCAPTCHA token the
 * KT/SKT/LGU+ portals require before sending an OTP. Bypassing the proxy for
 * Google + gstatic + recaptcha.net lets reCAPTCHA load directly while all
 * carrier traffic still flows through the Korean proxy.
 *
 * Playwright proxy.bypass is a comma-separated host list (leading-dot = suffix
 * match for subdomains).
 */
const PROXY_BYPASS = [
  "*.google.com",
  "google.com",
  "*.gstatic.com",
  "gstatic.com",
  "*.recaptcha.net",
  "recaptcha.net",
].join(",");

const LAUNCH_ARGS = [
  "--no-sandbox",
  "--disable-setuid-sandbox",
  "--disable-dev-shm-usage",
  "--disable-gpu",
  "--disable-extensions",
  "--disable-background-networking",
  "--no-first-run",
  "--no-default-browser-check",
  // NOTE: --single-process is intentionally omitted — it disables the V8 Proxy
  // resolver which breaks SOCKS5 proxy support entirely.
  "--disable-web-security",
  // Hide Chromium automation fingerprint so sites treat us as a normal Chrome browser
  "--disable-blink-features=AutomationControlled",
  "--disable-infobars",
];

class BrowserPool {
  private browser: Browser | null = null;

  async getBrowser(): Promise<Browser> {
    if (this.browser && this.browser.isConnected()) {
      return this.browser;
    }

    // Launch WITHOUT a proxy — proxy is applied per-context so each
    // verification request can pick a different proxy from the pool.
    logger.info({ chromiumPath: CHROMIUM_PATH }, "Launching Chromium (no-proxy at launch)");

    this.browser = await chromium.launch({
      executablePath: CHROMIUM_PATH,
      headless: true,
      args: LAUNCH_ARGS,
    });

    this.browser.on("disconnected", () => {
      logger.warn("Chromium disconnected — will relaunch on next request");
      this.browser = null;
    });

    return this.browser;
  }

  /**
   * Create a new browser context.
   *
   * @param proxy  Optional Playwright proxy config. When omitted, a random
   *               proxy is selected from the SOCKS5_PROXY_URL* pool.
   *               Pass `null` explicitly to force a direct (no-proxy) connection.
   * @param bypassOverride  Override for the proxy bypass list.
   * @param extraContextOptions  Additional Playwright context options (e.g. viewport, userAgent for mobile).
   * @param stealth  When true, inject the comprehensive reCAPTCHA-evasion init
   *                 script (LGU+ only). When false/omitted, only the minimal
   *                 legacy fingerprint hiding is applied (KT/SKT — do not regress).
   */
  async newContext(
    proxy?: { server: string; username?: string; password?: string } | null,
    bypassOverride?: string | null,
    extraContextOptions?: Record<string, unknown>,
    stealth?: boolean,
  ): Promise<BrowserContext> {
    const browser = await this.getBrowser();

    // Ensure proxy mechanisms are up before picking one. Both idempotent.
    // The SSH tunnel is opt-in (USE_SSH_TUNNEL) — it does not defeat the LGU+
    // reCAPTCHA wall and only adds cold-start latency to the default path.
    await Promise.all([
      USE_SSH_TUNNEL ? initSshTunnel() : Promise.resolve(),
      initLocalProxies(),
    ]);

    // Proxy selection for auto-pick (proxy === undefined):
    //   1. If USE_SSH_TUNNEL is enabled, prefer the SSH tunnel — it tunnels Google
    //      too (no bypass needed), so the reCAPTCHA token mints from the Korean exit
    //      IP. NOTE: this was tried as an LGU+ fix but does NOT defeat the v3
    //      Enterprise 401 (score is behavioral, not IP). Kept as an experiment only.
    //   2. Otherwise (default) use the local SOCKS5 forwarder, which CANNOT tunnel
    //      Google, so Google/reCAPTCHA must bypass the proxy (PROXY_BYPASS).
    // null = force direct; explicit object = use that proxy as-is.
    let proxyConfig: { server: string; username?: string; password?: string } | undefined;
    let defaultBypass = PROXY_BYPASS;
    if (proxy === undefined) {
      const sshProxy = USE_SSH_TUNNEL ? getSshProxy() : undefined;
      if (sshProxy) {
        proxyConfig = sshProxy;
        defaultBypass = ""; // route everything (incl. Google) through the Korean tunnel
      } else {
        proxyConfig = getRandomLocalProxy();
      }
    } else {
      proxyConfig = proxy ?? undefined;
    }

    // bypassOverride: undefined = use the selected proxy's default bypass; null = no
    // bypass (route everything through the proxy); string = use as-is.
    const bypass = bypassOverride === undefined ? defaultBypass : bypassOverride ?? "";

    if (proxyConfig) {
      logger.info(
        { server: proxyConfig.server, bypass },
        "Using local SOCKS5 forwarder for new browser context",
      );
    } else {
      logger.warn("No SOCKS5 proxy configured — browser will use direct connection");
    }

    const context = await browser.newContext({
      userAgent:
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/138.0.0.0 Safari/537.36",
      locale: "ko-KR",
      timezoneId: "Asia/Seoul",
      viewport: { width: 1280, height: 800 },
      ignoreHTTPSErrors: true,
      ...(proxyConfig ? { proxy: { ...proxyConfig, bypass } } : {}),
      ...extraContextOptions,
    });

    // Hide automation fingerprint — runs before every page navigation.
    if (stealth) {
      // LGU+ only: comprehensive, coherent desktop-Windows evasion (window.chrome,
      // realistic PluginArray, permissions.query, WebGL vendor/renderer, platform).
      await context.addInitScript(stealthInitScript);
    } else {
      // KT/SKT legacy minimal hiding — kept verbatim to avoid regressing flows
      // that currently work.
      await context.addInitScript(() => {
        Object.defineProperty(navigator, "webdriver", { get: () => undefined });
        Object.defineProperty(navigator, "plugins", { get: () => [1, 2, 3, 4, 5] });
        Object.defineProperty(navigator, "languages", { get: () => ["ko-KR", "ko", "en-US", "en"] });
      });
    }

    return context;
  }

  /**
   * Create a new page inside a fresh context.
   *
   * @param proxy  Forwarded to newContext(). See that method's jsdoc.
   * @param bypassOverride  Forwarded to newContext().
   * @param extraContextOptions  Forwarded to newContext() (e.g. mobile viewport/UA).
   */
  async newPage(
    proxy?: { server: string; username?: string; password?: string } | null,
    bypassOverride?: string | null,
    extraContextOptions?: Record<string, unknown>,
    stealth?: boolean,
  ): Promise<{ page: Page; context: BrowserContext }> {
    const context = await this.newContext(proxy, bypassOverride, extraContextOptions, stealth);
    const page = await context.newPage();
    return { page, context };
  }
}

export const browserPool = new BrowserPool();
