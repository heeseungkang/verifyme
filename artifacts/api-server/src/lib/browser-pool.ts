import { chromium, type Browser, type BrowserContext, type Page } from "playwright";
import { execSync, spawn } from "child_process";
import { existsSync } from "fs";
import { logger } from "./logger";
import { initLocalProxies, getRandomLocalProxy, getLocalProxyByIndex } from "./local-proxy";
import { initSshTunnel, getSshProxy, isSshConfigured } from "./ssh-tunnel";
import { stealthInitScript } from "./stealth";

// ── Xvfb 가상 디스플레이 자동 시작 ──────────────────────────────────────────
// reCAPTCHA v3 Enterprise는 headless 브라우저를 봇으로 감지 (document.hasFocus=false,
// screen 크기=0, outerWidth=0 등). xvfb-run (pkgs.xvfb-run)이 설치되어 있으면
// 가상 디스플레이를 띄우고 headless:false 로 Chromium을 실행해 점수를 높인다.
//
// 운영 환경(NODE_ENV=production)에서는 Autoscale(Cloud Run) 호환성을 위해
// Xvfb를 건너뛰고 headless:true 로 강제 실행한다.
// VNC 화면 보기는 개발 환경에서만 활성화된다.
const IS_PROD = process.env.NODE_ENV === "production";
let xvfbStarted = false;

function isDisplayFunctional(display: string): boolean {
  const match = display.match(/:(\d+)/);
  const num = match ? match[1] : "0";
  try {
    // Unix 도메인 소켓 존재 여부만 확인 (lock 파일은 없는 경우도 있음 — Replit :0 등)
    execSync(`test -S /tmp/.X11-unix/X${num}`, { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
}

async function ensureXvfb(): Promise<void> {
  if (IS_PROD) return; // 운영 환경: Xvfb 건너뜀, headless 모드 사용
  if (xvfbStarted) return;
  if (process.env.DISPLAY) {
    if (isDisplayFunctional(process.env.DISPLAY)) {
      // DISPLAY가 설정돼 있고 X 서버 lock 파일도 존재 → 사용 가능
      xvfbStarted = true;
      logger.info({ display: process.env.DISPLAY }, "Xvfb: DISPLAY already set and verified — skip launch");
      return;
    }
    // DISPLAY는 있지만 실제 X 서버 없음 (Cloud Run 등) → 지우고 Xvfb 시도
    logger.info(
      { display: process.env.DISPLAY },
      "Xvfb: DISPLAY set but X server not running — clearing and attempting Xvfb",
    );
    delete process.env.DISPLAY;
  }
  return new Promise<void>((resolve) => {
    try {
      // xvfb-run 스크립트가 PATH에 추가하는 nix store 경로에서 Xvfb 찾기
      const NIX_XVFB = "/nix/store/sx3d9r61bi7xpg1vjiyvbay99634i282-xorg-server-21.1.18/bin/Xvfb";
      let xvfbPath: string;
      try {
        xvfbPath = execSync("which Xvfb 2>/dev/null || echo ''", { encoding: "utf8" }).trim();
        if (!xvfbPath) xvfbPath = NIX_XVFB;
      } catch {
        xvfbPath = NIX_XVFB;
      }
      // nix 경로가 실제로 존재하는지 확인
      try { execSync(`test -x "${xvfbPath}"`, { stdio: "ignore" }); } catch {
        logger.warn({ xvfbPath }, "Xvfb not found — headless mode will be used (lower reCAPTCHA score)");
        xvfbStarted = true;
        resolve();
        return;
      }
      const proc = spawn(xvfbPath, [":99", "-screen", "0", "1280x720x24", "-ac"], {
        detached: true,
        stdio: "ignore",
      });
      proc.unref();
      process.env.DISPLAY = ":99";
      xvfbStarted = true;
      // Xvfb가 소켓을 열 때까지 잠시 대기
      setTimeout(() => {
        logger.info({ display: ":99", pid: proc.pid }, "Xvfb: virtual display started");
        resolve();
      }, 800);
    } catch (e) {
      logger.warn({ err: String(e) }, "Xvfb 시작 실패 — headless 모드 폴백");
      xvfbStarted = true;
      resolve();
    }
  });
}

/** VNC 서버 등 외부 모듈에서 Xvfb 기동을 보장할 때 사용 */
export async function ensureVirtualDisplay(): Promise<void> {
  await ensureXvfb();
}

function findChromiumPath(): string {
  const envPath = process.env.CHROMIUM_PATH || process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH;
  if (envPath) {
    if (existsSync(envPath)) return envPath;
    logger.warn(
      { envPath },
      "CHROMIUM_PATH/PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH points to a non-existent file " +
        "(possibly stale Nix store hash); falling back to which chromium"
    );
  }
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
  "*.googleapis.com",
  "googleapis.com",
  "*.gstatic.com",
  "gstatic.com",
  "*.recaptcha.net",
  "recaptcha.net",
].join(",");

const LAUNCH_ARGS = [
  "--no-sandbox",
  "--disable-dev-shm-usage",
  "--disable-gpu",
  "--disable-extensions",
  // "--disable-background-networking" 제거 — reCAPTCHA Enterprise가 Google 서버와
  // 통신하는 백그라운드 네트워크 요청을 막아 ERR_TUNNEL_CONNECTION_FAILED 유발
  "--no-first-run",
  "--no-default-browser-check",
  // NOTE: --single-process is intentionally omitted — it disables the V8 Proxy
  // resolver which breaks SOCKS5 proxy support entirely.
  "--disable-web-security",
  // Hide Chromium automation fingerprint so sites treat us as a normal Chrome browser
  "--disable-blink-features=AutomationControlled",
  "--disable-infobars",
  // 금융인증서(YESKEY) SDK는 window.open() 팝업 또는 동적 iframe을 통해 UI를 로드한다.
  // Chromium 기본 팝업 차단이 활성화되면 SDK가 sdk-ver-check 이후 silently 멈춘다.
  "--disable-popup-blocking",
  // WebRTC IP 누출 차단 — SOCKS5/SSH 프록시 사용 시 WebRTC peer connection이
  // 프록시를 우회해 실제 서버 IP를 노출할 수 있음. reCAPTCHA Enterprise가 이를
  // 탐지해 datacenter IP로 판정 → 낮은 점수. non-proxied UDP를 비활성화한다.
  "--webrtc-ip-handling-policy=disable_non_proxied_udp",
  "--enforce-webrtc-ip-permission-check",
  "--disable-features=WebRtcHideLocalIpsWithMdns",
];

class BrowserPool {
  private browser: Browser | null = null;

  async getBrowser(): Promise<Browser> {
    if (this.browser && this.browser.isConnected()) {
      return this.browser;
    }

    // 운영: headless 강제. 개발: Xvfb 가상 디스플레이가 있으면 headless:false 로 reCAPTCHA 점수 향상
    const headless = IS_PROD || (await ensureXvfb(), !process.env.DISPLAY);
    logger.info({ chromiumPath: CHROMIUM_PATH, headless, display: process.env.DISPLAY ?? "none" }, "Launching Chromium");

    this.browser = await chromium.launch({
      executablePath: CHROMIUM_PATH,
      headless,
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
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.6367.207 Safari/537.36",
      locale: "ko-KR",
      timezoneId: "Asia/Seoul",
      viewport: { width: 1280, height: 800 },
      ignoreHTTPSErrors: true,
      ...(proxyConfig ? { proxy: { ...proxyConfig, bypass } } : {}),
      ...extraContextOptions,
    });

    // Playwright Chromium은 sec-ch-ua를 '"Not)A;Brand";v="8", "Chromium";v="138"' 으로
    // 자동 설정한다 — "Google Chrome" 브랜드가 없어서 Cloudflare Bot Management가
    // 자동화 브라우저로 탐지할 수 있다. extraHTTPHeaders로 실제 Chrome 형식을 강제한다.
    await context.setExtraHTTPHeaders({
      "sec-ch-ua": '"Not)A;Brand";v="8", "Chromium";v="138", "Google Chrome";v="138"',
      "sec-ch-ua-mobile": "?0",
      "sec-ch-ua-platform": '"Windows"',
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

  /**
   * 금융인증서 전용: 영구 프로필 디렉터리로 launchPersistentContext를 연다.
   * 브라우저 세션 데이터(localStorage/IndexedDB/쿠키)가 userDataDir에 저장되어
   * 재시작해도 금융인증서 로그인 상태가 유지된다.
   * gov.kr은 한국 IP가 필요하므로 SOCKS5 프록시를 통해 접속한다.
   */
  async newPersistentPage(
    userDataDir: string,
    options?: { headless?: boolean },
  ): Promise<{ page: Page; context: BrowserContext }> {
    const defaultHeadless = IS_PROD || (await ensureXvfb(), !process.env.DISPLAY);
    const headless = options?.headless ?? defaultHeadless;

    // 프록시 선택. 금융인증서 연결기기 IP 바인딩 때문에 setup/verify는 반드시
    // 동일한 exit IP를 써야 한다(exit IP가 바뀌면 auto-conn-check가 "연결기기
    // 정보가 잘못되었습니다"로 실패). 우선순위:
    //   1. SSH 터널(고정 단일 한국 IP)이 설정돼 있으면 최우선 — 가장 안정적.
    //   2. FINAUTH_PROXY_INDEX 지정 시 해당 SOCKS5 업스트림에 고정.
    //   3. (비권장) 랜덤 로컬 프록시 — exit IP가 회전하면 기기 바인딩이 깨진다.
    await initLocalProxies();
    let proxyConfig: { server: string; username?: string; password?: string } | undefined;
    let persistentBypass = PROXY_BYPASS;
    // SSH 터널은 게이트웨이가 실제 접속 가능할 때만(USE_SSH_TUNNEL=1) 우선 사용.
    // 미접속 상태에서 켜두면 매 호출이 25초 타임아웃을 기다리므로 기본은 off.
    if (USE_SSH_TUNNEL && isSshConfigured()) {
      await initSshTunnel();
      const ssh = getSshProxy();
      if (ssh) {
        proxyConfig = ssh;
        persistentBypass = ""; // 고정 한국 IP로 전부 라우팅(Google 포함)
      }
    }
    if (!proxyConfig) {
      // SSH 터널이 없으면 고정 인덱스 사용. 기본값 0 — setup/verify가 같은
      // 업스트림(=같은 exit IP)을 쓰도록 보장한다. 랜덤이면 매 실행마다 IP가
      // 바뀌어 연결기기 바인딩이 깨진다(auto-conn-check 000003).
      const pinIdx = process.env.FINAUTH_PROXY_INDEX?.trim();
      const idx = pinIdx ? Number(pinIdx) : 0;
      proxyConfig = getLocalProxyByIndex(idx);
    }
    if (proxyConfig) {
      logger.info(
        { server: proxyConfig.server, bypass: persistentBypass, ssh: isSshConfigured() },
        "Persistent context: proxy selected for gov.kr",
      );
    } else {
      logger.warn("Persistent context: no proxy available — direct connection to gov.kr");
    }

    logger.info({ userDataDir, headless }, "Launching persistent Chromium context");

    const context = await chromium.launchPersistentContext(userDataDir, {
      executablePath: CHROMIUM_PATH,
      headless,
      args: LAUNCH_ARGS,
      userAgent:
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.6367.207 Safari/537.36",
      locale:          "ko-KR",
      timezoneId:      "Asia/Seoul",
      viewport:        { width: 1280, height: 800 },
      ignoreHTTPSErrors: true,
      ...(proxyConfig ? { proxy: { ...proxyConfig, bypass: persistentBypass } } : {}),
    });

    await context.addInitScript(() => {
      Object.defineProperty(navigator, "webdriver", { get: () => undefined });
      Object.defineProperty(navigator, "plugins",   { get: () => [1, 2, 3, 4, 5] });
      Object.defineProperty(navigator, "languages", { get: () => ["ko-KR", "ko", "en-US", "en"] });
    });

    // launchPersistentContext는 초기 빈 탭 하나를 자동으로 연다
    const pages = context.pages();
    const page = pages.length > 0 ? pages[0]! : await context.newPage();
    return { page, context };
  }
}

export const browserPool = new BrowserPool();
