// @ts-nocheck
// stealth.ts — addInitScript 로 직렬화되어 브라우저 컨텍스트에서 실행되는 코드.
// 브라우저 전용 DOM API(Plugin, MimeType, window, document 등)를 사용하므로
// Node.js tsconfig 타입체크 범위에서 제외한다.
import type { Page } from "playwright";

/**
 * 브라우저 런타임 신호 우회 (reCAPTCHA v3 Enterprise 대응).
 *
 * LGU+ 데스크톱 프로필 전용. addInitScript 로 주입되어 페이지의 모든 스크립트보다
 * 먼저 실행되며, reCAPTCHA 가 점수화하는 자동화 지문을 실제 Windows Chrome 처럼
 * 위장한다:
 *   - window.chrome / chrome.runtime 재구성
 *   - navigator.plugins (현실적 PluginArray — 절대 [1,2,3,4,5] 같은 가짜 금지)
 *   - navigator.permissions.query 자연화
 *   - WebGL UNMASKED_VENDOR/RENDERER (ANGLE/Intel — Windows UA 와 일관)
 *   - navigator.platform = "Win32" (헤드리스 리눅스의 "Linux x86_64" 노출 차단)
 *   - navigator.webdriver = false
 *   - 패치한 함수의 toString() 이 네이티브 코드로 보이도록 마스킹
 *
 * ⚠️ 이 함수는 완전 자기완결이어야 한다. addInitScript 는 함수를 직렬화해서
 * 페이지 컨텍스트에서 실행하므로 이 모듈 스코프의 어떤 변수도 참조할 수 없다.
 *
 * ⚠️ 데스크톱 Windows 지문과 일관됨(Win32 + ANGLE/Intel). 모바일 UA 에 재사용 금지
 * — 데스크톱 GPU/플랫폼이 모바일 UA 와 충돌해 오히려 점수를 낮춘다.
 */
export function stealthInitScript(): void {
  /* ── 0. toString 마스킹 ────────────────────────────────────────────────
   * 우리가 교체한 함수에 .toString() 을 호출하면 "[native code]" 가 보이도록.
   * (puppeteer-stealth 방식의 Function.prototype.toString 프록시) */
  const nativeToString = Function.prototype.toString;
  const patched = new WeakMap<object, string>();
  const toStringProxy = new Proxy(nativeToString, {
    apply(target, thisArg, args) {
      if (thisArg && typeof thisArg === "object" && patched.has(thisArg)) {
        return `function ${patched.get(thisArg as object)}() { [native code] }`;
      }
      if (typeof thisArg === "function" && patched.has(thisArg as unknown as object)) {
        return `function ${patched.get(thisArg as unknown as object)}() { [native code] }`;
      }
      return Reflect.apply(target, thisArg, args);
    },
  });
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  (Function.prototype as any).toString = toStringProxy;
  const native = <T>(fn: T, name: string): T => {
    if (typeof fn === "function") patched.set(fn as unknown as object, name);
    return fn;
  };

  const defineGetter = (
    obj: object,
    prop: string,
    getter: () => unknown,
    name: string,
  ): void => {
    native(getter, name);
    try {
      Object.defineProperty(obj, prop, { get: getter, configurable: true, enumerable: true });
    } catch {
      /* property may be non-configurable in some embeddings — ignore */
    }
  };

  const navProto = Object.getPrototypeOf(navigator) as object;

  /* ── 1. navigator.webdriver = false (실제 Chrome 과 동일) ─────────────── */
  defineGetter(navProto, "webdriver", () => false, "get webdriver");

  /* ── 2. navigator.platform / languages / hardware (Windows 일관) ──────── */
  defineGetter(navProto, "platform", () => "Win32", "get platform");
  defineGetter(navProto, "languages", () => ["ko-KR", "ko", "en-US", "en"], "get languages");
  // 헤드리스가 0 을 보고하는 경우가 있어 현실적 코어 수로 고정
  if (!navigator.hardwareConcurrency) {
    defineGetter(navProto, "hardwareConcurrency", () => 8, "get hardwareConcurrency");
  }

  /* ── 3. window.chrome / chrome.runtime 재구성 ─────────────────────────── */
  const w = window as unknown as Record<string, unknown>;
  if (!w.chrome) {
    const timeBase = Date.now() / 1000;
    w.chrome = {
      app: {
        isInstalled: false,
        InstallState: { DISABLED: "disabled", INSTALLED: "installed", NOT_INSTALLED: "not_installed" },
        RunningState: { CANNOT_RUN: "cannot_run", READY_TO_RUN: "ready_to_run", RUNNING: "running" },
      },
      runtime: {
        OnInstalledReason: { CHROME_UPDATE: "chrome_update", INSTALL: "install", SHARED_MODULE_UPDATE: "shared_module_update", UPDATE: "update" },
        OnRestartRequiredReason: { APP_UPDATE: "app_update", OS_UPDATE: "os_update", PERIODIC: "periodic" },
        PlatformArch: { ARM: "arm", ARM64: "arm64", MIPS: "mips", MIPS64: "mips64", X86_32: "x86-32", X86_64: "x86-64" },
        PlatformNaclArch: { ARM: "arm", MIPS: "mips", MIPS64: "mips64", X86_32: "x86-32", X86_64: "x86-64" },
        PlatformOs: { ANDROID: "android", CROS: "cros", LINUX: "linux", MAC: "mac", OPENBSD: "openbsd", WIN: "win" },
        RequestUpdateCheckStatus: { NO_UPDATE: "no_update", THROTTLED: "throttled", UPDATE_AVAILABLE: "update_available" },
        connect: native(() => ({}), "connect"),
        sendMessage: native(() => undefined, "sendMessage"),
      },
      csi: native(() => ({ onloadT: Date.now(), pageT: Math.random() * 1000, startE: Date.now(), tran: 15 }), "csi"),
      loadTimes: native(() => ({
        commitLoadTime: timeBase - Math.random() * 3,
        connectionInfo: "h2",
        finishDocumentLoadTime: timeBase - Math.random(),
        finishLoadTime: timeBase - Math.random(),
        firstPaintAfterLoadTime: 0,
        firstPaintTime: timeBase - Math.random(),
        navigationType: "Other",
        npnNegotiatedProtocol: "h2",
        requestTime: timeBase - Math.random() * 5,
        startLoadTime: timeBase - Math.random() * 4,
        wasAlternateProtocolAvailable: false,
        wasFetchedViaSpdy: true,
        wasNpnNegotiated: true,
      }), "loadTimes"),
    };
  }

  /* ── 4. navigator.plugins / mimeTypes (실제 Chrome PDF 뷰어 5종) ──────── */
  try {
    const pluginMeta = [
      { name: "PDF Viewer", filename: "internal-pdf-viewer", description: "Portable Document Format" },
      { name: "Chrome PDF Viewer", filename: "internal-pdf-viewer", description: "Portable Document Format" },
      { name: "Chromium PDF Viewer", filename: "internal-pdf-viewer", description: "Portable Document Format" },
      { name: "Microsoft Edge PDF Viewer", filename: "internal-pdf-viewer", description: "Portable Document Format" },
      { name: "WebKit built-in PDF", filename: "internal-pdf-viewer", description: "Portable Document Format" },
    ];

    const mimeA = { type: "application/pdf", suffixes: "pdf", description: "Portable Document Format" };
    const mimeB = { type: "text/pdf", suffixes: "pdf", description: "Portable Document Format" };

    const mimeArr = Object.create(MimeTypeArray.prototype) as MimeTypeArray;
    const pluginArr = Object.create(PluginArray.prototype) as PluginArray;

    pluginMeta.forEach((meta, i) => {
      const plugin = Object.create(Plugin.prototype) as Plugin;
      Object.defineProperties(plugin, {
        name: { value: meta.name, enumerable: true },
        filename: { value: meta.filename, enumerable: true },
        description: { value: meta.description, enumerable: true },
        length: { value: 2, enumerable: false },
      });
      [mimeA, mimeB].forEach((m, j) => {
        const mime = Object.create(MimeType.prototype) as MimeType;
        Object.defineProperties(mime, {
          type: { value: m.type, enumerable: true },
          suffixes: { value: m.suffixes, enumerable: true },
          description: { value: m.description, enumerable: true },
          enabledPlugin: { value: plugin, enumerable: true },
        });
        Object.defineProperty(plugin, j, { value: mime, enumerable: true });
      });
      Object.defineProperty(pluginArr, i, { value: plugin, enumerable: true });
      Object.defineProperty(pluginArr, meta.name, { value: plugin });
    });
    Object.defineProperty(pluginArr, "length", { value: pluginMeta.length });

    [mimeA, mimeB].forEach((m, i) => {
      const mime = Object.create(MimeType.prototype) as MimeType;
      Object.defineProperties(mime, {
        type: { value: m.type, enumerable: true },
        suffixes: { value: m.suffixes, enumerable: true },
        description: { value: m.description, enumerable: true },
      });
      Object.defineProperty(mimeArr, i, { value: mime, enumerable: true });
      Object.defineProperty(mimeArr, m.type, { value: mime });
    });
    Object.defineProperty(mimeArr, "length", { value: 2 });

    defineGetter(navProto, "plugins", () => pluginArr, "get plugins");
    defineGetter(navProto, "mimeTypes", () => mimeArr, "get mimeTypes");
  } catch {
    /* PluginArray/MimeType may be unavailable in some contexts — skip */
  }

  /* ── 5. navigator.permissions.query 자연화 ───────────────────────────── */
  try {
    const permissions = navigator.permissions;
    const originalQuery = permissions.query.bind(permissions);
    const patchedQuery = function query(
      this: unknown,
      params: PermissionDescriptor,
    ): Promise<PermissionStatus> {
      if (params && params.name === "notifications") {
        return Promise.resolve({
          state: Notification.permission,
          name: "notifications",
          onchange: null,
          addEventListener: () => undefined,
          removeEventListener: () => undefined,
          dispatchEvent: () => false,
        } as unknown as PermissionStatus);
      }
      return originalQuery(params);
    };
    native(patchedQuery, "query");
    Object.defineProperty(permissions, "query", {
      value: patchedQuery,
      configurable: true,
      writable: true,
    });
  } catch {
    /* permissions API unavailable — skip */
  }

  /* ── 6. WebGL UNMASKED vendor/renderer (ANGLE/Intel, Windows 일관) ────── */
  const VENDOR = 37445; // UNMASKED_VENDOR_WEBGL
  const RENDERER = 37446; // UNMASKED_RENDERER_WEBGL
  const spoofGetParameter = (proto: { getParameter: (p: number) => unknown } | undefined) => {
    if (!proto || !proto.getParameter) return;
    const orig = proto.getParameter;
    const patchedGet = function getParameter(this: unknown, parameter: number): unknown {
      if (parameter === VENDOR) return "Google Inc. (Intel)";
      if (parameter === RENDERER) {
        return "ANGLE (Intel, Intel(R) UHD Graphics 630 Direct3D11 vs_5_0 ps_5_0, D3D11)";
      }
      return (orig as (p: number) => unknown).call(this, parameter);
    };
    native(patchedGet, "getParameter");
    proto.getParameter = patchedGet as typeof orig;
  };
  try {
    spoofGetParameter(
      (window as unknown as { WebGLRenderingContext?: { prototype: { getParameter: (p: number) => unknown } } })
        .WebGLRenderingContext?.prototype,
    );
    spoofGetParameter(
      (window as unknown as { WebGL2RenderingContext?: { prototype: { getParameter: (p: number) => unknown } } })
        .WebGL2RenderingContext?.prototype,
    );
  } catch {
    /* WebGL unavailable — skip */
  }

  /* ── 7. navigator.userAgentData (User-Agent Client Hints) ───────────────
   * 헤드리스 Chromium은 platform을 "Linux"로 반환한다.
   * Windows NT 10 UA 문자열과 불일치 → reCAPTCHA Enterprise가 즉시 감지.
   * platform을 "Windows"로 고정하고, getHighEntropyValues()도 동일하게 패치.  */
  try {
    const uaData = (navigator as unknown as Record<string, unknown>).userAgentData as
      | undefined
      | {
          brands: { brand: string; version: string }[];
          mobile: boolean;
          platform: string;
          getHighEntropyValues: (hints: string[]) => Promise<Record<string, unknown>>;
        };
    if (uaData) {
      const brandsFixed = [
        { brand: "Not)A;Brand", version: "8" },
        { brand: "Chromium", version: "138" },
        { brand: "Google Chrome", version: "138" },
      ];
      const origProto = Object.getPrototypeOf(uaData) as object;
      const patchedUAData = Object.create(origProto) as Record<string, unknown>;
      const highEntropyBase: Record<string, unknown> = {
        brands: brandsFixed,
        mobile: false,
        platform: "Windows",
        architecture: "x86",
        bitness: "64",
        model: "",
        platformVersion: "10.0.0",
        uaFullVersion: "138.0.0.0",
        fullVersionList: [
          { brand: "Not)A;Brand", version: "8.0.0.0" },
          { brand: "Chromium", version: "138.0.0.0" },
          { brand: "Google Chrome", version: "138.0.0.0" },
        ],
      };
      Object.defineProperties(patchedUAData, {
        brands: { get: () => brandsFixed, enumerable: true, configurable: true },
        mobile: { get: () => false, enumerable: true, configurable: true },
        platform: { get: () => "Windows", enumerable: true, configurable: true },
        getHighEntropyValues: {
          value: native(
            (hints: string[]) => Promise.resolve(
              Object.fromEntries(
                hints
                  .filter((h) => h in highEntropyBase)
                  .map((h) => [h, highEntropyBase[h]]),
              ),
            ),
            "getHighEntropyValues",
          ),
          enumerable: true,
          configurable: true,
          writable: true,
        },
        toJSON: {
          value: native(() => ({ brands: brandsFixed, mobile: false, platform: "Windows" }), "toJSON"),
          enumerable: false,
          configurable: true,
          writable: true,
        },
      });
      defineGetter(navProto, "userAgentData", () => patchedUAData, "get userAgentData");
    }
  } catch {
    /* userAgentData unavailable — skip */
  }

  /* ── 8. navigator.connection (Network Information API) ──────────────────
   * 헤드리스 환경에서 connection이 undefined일 수 있음.
   * reCAPTCHA가 null 체크 → 봇 신호. 4G 연결로 위장한다.               */
  try {
    if (!(navigator as unknown as Record<string, unknown>).connection) {
      const fakeConn = {
        effectiveType: "4g",
        downlink: 10,
        rtt: 50,
        saveData: false,
        type: "wifi",
        onchange: null,
        addEventListener: native(() => undefined, "addEventListener"),
        removeEventListener: native(() => undefined, "removeEventListener"),
        dispatchEvent: native(() => false, "dispatchEvent"),
      };
      defineGetter(navProto, "connection", () => fakeConn, "get connection");
    }
  } catch {
    /* connection API unavailable — skip */
  }

  /* ── 9. document.hasFocus() → true ───────────────────────────────────────
   * 헤드리스 Chromium은 hasFocus()가 false를 반환한다. reCAPTCHA Enterprise는
   * 이를 즉각 봇 신호로 판정해 점수를 0.1 이하로 낮춘다.                */
  try {
    const origHasFocus = document.hasFocus.bind(document);
    const fakeHasFocus = native(function hasFocus() { return true; }, "hasFocus");
    Object.defineProperty(document, "hasFocus", { value: fakeHasFocus, configurable: true, writable: true });
    void origHasFocus; // unused ref 방지
  } catch { /* ignore */ }

  /* ── 10. screen 크기 + window outer 크기 (헤드리스에서 0 / 비정상) ───────
   * reCAPTCHA는 screen.width/height 가 0 이거나 outerWidth == 0 이면
   * 봇으로 판정한다. 1280×720 데스크톱 환경으로 고정.                   */
  try {
    const screenProto = Object.getPrototypeOf(screen) as object;
    const screenDefs: [string, number][] = [
      ["width", 1280], ["height", 720],
      ["availWidth", 1280], ["availHeight", 720],
      ["colorDepth", 24], ["pixelDepth", 24],
    ];
    for (const [prop, val] of screenDefs) {
      try {
        defineGetter(screenProto, prop, () => val, `get ${prop}`);
      } catch { /* skip if non-configurable */ }
    }
  } catch { /* screen proto unavailable — skip */ }

  try {
    // outerWidth/outerHeight — 헤드리스에서 0 이면 즉시 감지
    if (window.outerWidth === 0) {
      defineGetter(window, "outerWidth", () => 1280, "get outerWidth");
    }
    if (window.outerHeight === 0) {
      defineGetter(window, "outerHeight", () => 720, "get outerHeight");
    }
  } catch { /* ignore */ }

  /* ── 11. devicePixelRatio (헤드리스에서 1 또는 불일치) ─────────────────
   * Windows 기본 DPR = 1. 명시적으로 고정해 불일치를 방지한다.          */
  try {
    if (window.devicePixelRatio !== 1) {
      defineGetter(window, "devicePixelRatio", () => 1, "get devicePixelRatio");
    }
  } catch { /* ignore */ }

  /* ── 12. navigator.deviceMemory (헤드리스에서 undefined 또는 낮은 값) ───
   * reCAPTCHA Enterprise는 deviceMemory가 낮거나 없으면 봇 신호로 판정.
   * 일반 데스크톱 = 8GB.                                                  */
  try {
    if (!(navigator as unknown as Record<string, unknown>).deviceMemory) {
      defineGetter(navProto, "deviceMemory", () => 8, "get deviceMemory");
    }
  } catch { /* ignore */ }

  /* ── 13. navigator.hardwareConcurrency (기본값 낮으면 봇 감지) ─────────
   * 일반 데스크톱 CPU = 8 코어.                                           */
  try {
    if (navigator.hardwareConcurrency < 4) {
      defineGetter(navProto, "hardwareConcurrency", () => 8, "get hardwareConcurrency");
    }
  } catch { /* ignore */ }

  /* ── 14. navigator.getBattery() → resolved Promise (desktop = undefined) 
   * reCAPTCHA가 getBattery 없음을 체크할 수 있음. 데스크톱은 원래 없으므로
   * 실제 Chrome처럼 "not a function" 대신 undefined로 설정.              */
  /* navigator.getBattery is already absent on most desktop Chrome — skip */

  /* ── 15. Intl timezone 일관성 검증 패치 ─────────────────────────────────
   * context.timezoneId = "Asia/Seoul" 이 설정됐으므로 실제로는 이미 올바름.
   * 추가 패치 불필요.                                                     */
}

// ---------------------------------------------------------------------------
// 휴먼 라이크 입력 헬퍼 (Node/Playwright 측 — reCAPTCHA 행동 점수의 핵심)
// ---------------------------------------------------------------------------

export const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));
const rand = (min: number, max: number): number => min + Math.random() * (max - min);

/** 페이지별 마지막 마우스 좌표 (곡선 시작점 추정용). */
const lastPos = new WeakMap<Page, { x: number; y: number }>();

/**
 * 인간다운 마우스 이동 — 이징 곡선 + 미세 노이즈로 직선/순간이동을 회피.
 */
export async function humanMove(page: Page, toX: number, toY: number): Promise<void> {
  const from = lastPos.get(page) ?? { x: rand(40, 200), y: rand(40, 200) };
  const steps = Math.floor(rand(18, 32));
  for (let i = 1; i <= steps; i++) {
    const t = i / steps;
    // easeInOutQuad + 약간의 좌우 흔들림
    const eased = t < 0.5 ? 2 * t * t : -1 + (4 - 2 * t) * t;
    const noise = (Math.random() - 0.5) * 2.4;
    const x = from.x + (toX - from.x) * eased + noise;
    const y = from.y + (toY - from.y) * eased + noise;
    await page.mouse.move(x, y);
    await sleep(rand(6, 18));
  }
  await page.mouse.move(toX, toY);
  lastPos.set(page, { x: toX, y: toY });
}

/** 셀렉터 요소의 중심(살짝 랜덤 오프셋)으로 마우스를 옮긴 뒤 실제 클릭. */
export async function humanClick(page: Page, selector: string, timeout = 4_000): Promise<boolean> {
  try {
    const el = page.locator(selector).first();
    await el.waitFor({ state: "visible", timeout });
    await el.scrollIntoViewIfNeeded({ timeout }).catch(() => {});
    const box = await el.boundingBox();
    if (!box) return false;
    const tx = box.x + box.width / 2 + rand(-Math.min(6, box.width / 4), Math.min(6, box.width / 4));
    const ty = box.y + box.height / 2 + rand(-Math.min(4, box.height / 4), Math.min(4, box.height / 4));
    await humanMove(page, tx, ty);
    await sleep(rand(50, 160));
    await page.mouse.down();
    await sleep(rand(30, 90));
    await page.mouse.up();
    return true;
  } catch {
    return false;
  }
}

/**
 * 실제 키 입력으로 텍스트 타이핑 (문자당 지연 + 가끔 멈칫).
 * React 제어 입력도 실제 keydown/input 이벤트로 상태가 갱신된다.
 * 클릭 실패/값 미반영 시 호출 측에서 JS 폴백을 사용할 수 있도록 성공 여부 반환.
 */
export async function humanType(page: Page, selector: string, text: string): Promise<boolean> {
  const clicked = await humanClick(page, selector);
  if (!clicked) {
    try {
      await page.locator(selector).first().focus();
    } catch {
      return false;
    }
  }
  await sleep(rand(120, 280));
  for (const ch of text) {
    await page.keyboard.type(ch);
    await sleep(rand(45, 130));
    if (Math.random() < 0.06) await sleep(rand(250, 600)); // 생각하는 듯한 멈칫
  }
  return true;
}
