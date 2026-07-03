/**
 * 주민등록증 본인확인 자동화 — 금융인증서(개인용) 방식
 *
 * ─ 최초 1회 setup ─────────────────────────────────────────────────────────
 *   setupRequest()  : gov.kr 접속 → 금융인증서 개인용 → 전화/생년월일/이름 입력
 *                     → "다음부터 본인인증 생략하기" 체크 → "문자인증" 클릭
 *                     → 페이지를 열어둔 채 대기 (in-memory live session)
 *   setupConfirm()  : SMS OTP 입력 → PIN 2회 입력 → 프로필 저장
 *
 * ─ 이후 요청 ────────────────────────────────────────────────────────────
 *   verifyIdCard()  : 저장된 프로필로 금융인증서 로드 → PIN만 입력
 *                     → 성명/주민번호/발급일자 입력 → 캡차 → 결과 파싱
 *
 * 환경변수 (secrets):
 *   FINAUTH_PIN       : 6자리 숫자 PIN  (e.g. "110700")
 *   FINAUTH_PHONE     : 본인 전화번호   (e.g. "010-4430-9113")
 *   FINAUTH_BIRTHDATE : 생년월일        (e.g. "1976/02/01")
 *   FINAUTH_NAME      : 성명            (e.g. "강희승")
 *
 * 프로필 저장 위치: FINAUTH_PROFILE_DIR env 또는 ~/govkr-finauth
 */

import { mkdirSync, existsSync, rmSync } from "fs";
import { join } from "path";
import { homedir } from "os";
import { createHash } from "crypto";
import { type BrowserContext, type Page, type Frame, type FrameLocator, type Locator } from "playwright";
import { logger } from "./logger";
import { browserPool } from "./browser-pool";
import { backupProfileToStorage } from "./profile-storage";
import { startCapture, stopCapture } from "./carrier-shots";

const GOVKR_URL = "https://www.gov.kr/main?a=AA090UserJuminIsCertApp&img=031#noaction";
const NAV_TIMEOUT  = 45_000;
const DOM_TIMEOUT  = 20_000;
const MAX_CAPTCHA_TRIES = 10;

const GROQ_URL   = "https://api.groq.com/openai/v1/chat/completions";
const GEMINI_URL = "https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent";
const OPENAI_URL = "https://api.openai.com/v1/chat/completions";
/** Cloudflare Workers AI — 계정 ID는 런타임에 env에서 읽음 */
function cfAiUrl(model: string): string {
  const accountId = process.env.CLOUDFLARE_ACCOUNT_ID;
  if (!accountId) throw new Error("CLOUDFLARE_ACCOUNT_ID 미설정");
  return `https://api.cloudflare.com/client/v4/accounts/${accountId}/ai/run/${model}`;
}

const CAPTCHA_PROMPT = "이 보안문자 이미지의 문자를 읽어 주세요. 영문자와 숫자가 섞일 수 있습니다. 보이는 문자만 공백 없이 그대로 답하고 다른 설명은 하지 마세요.";

export function getProfileDir(): string {
  return process.env.FINAUTH_PROFILE_DIR ?? join(homedir(), "govkr-finauth");
}

// ---------------------------------------------------------------------------
// Error class
// ---------------------------------------------------------------------------
export class IdCardError extends Error {
  constructor(
    message: string,
    public readonly code:
      | "SETUP_REQUIRED"
      | "SETUP_IN_PROGRESS"
      | "NO_SETUP_SESSION"
      | "PIN_ENTRY_FAILED"
      | "CAPTCHA_FAILED"
      | "TIMEOUT"
      | "FAILED"
      | "PAGE_ERROR",
  ) {
    super(message);
    this.name = "IdCardError";
  }
}

// ---------------------------------------------------------------------------
// Persistent context helpers
// ---------------------------------------------------------------------------
async function openPersistentPage(
  options?: { headless?: boolean },
): Promise<{ page: Page; context: BrowserContext }> {
  const profileDir = getProfileDir();
  mkdirSync(profileDir, { recursive: true });

  // setup 세션이 아직 같은 프로필을 점유 중이면 닫는다
  if (_setupSession) {
    logger.warn("openPersistentPage: _setupSession 이 열려 있어 강제 종료");
    await _setupSession.context.close().catch(() => {});
    _setupSession = null;
    _pendingOtpCallback = null;
    await new Promise((r) => setTimeout(r, 500)); // Chromium이 lock 해제할 시간
  }

  // Chromium SingletonLock 파일이 남아 있으면 삭제 후 재시도
  const lockFile = join(profileDir, "SingletonLock");
  try {
    if (existsSync(lockFile)) {
      rmSync(lockFile, { force: true });
      logger.warn({ lockFile }, "SingletonLock 삭제 후 재시도");
    }
  } catch { /* ignore */ }

  // 첫 시도
  try {
    return await browserPool.newPersistentPage(profileDir, options);
  } catch (e: unknown) {
    const msg = String(e);
    // "Opening in existing browser session" 에러인 경우 lock 파일 삭제 후 1회 재시도
    if (msg.includes("existing browser session") || msg.includes("SingletonLock")) {
      logger.warn("launchPersistentContext 충돌 — SingletonLock 삭제 후 재시도");
      try { rmSync(lockFile, { force: true }); } catch { /* ignore */ }
      await new Promise((r) => setTimeout(r, 800));
      return await browserPool.newPersistentPage(profileDir, options);
    }
    throw e;
  }
}

// ---------------------------------------------------------------------------
// Iframe helpers — 금융인증서 UI는 YESKEY 동적 iframe (4user.yeskey.or.kr)
// ---------------------------------------------------------------------------

/** getCertFrame 반환 타입 — Frame(URL 직접 탐색) 또는 FrameLocator(CSS 폴백) */
type CertFrame = Frame | FrameLocator;

/**
 * outer YESKEY Frame에서 실제 UI(전화번호 input 등)가 있는 Frame/FrameLocator 반환.
 *
 * 배경: YESKEY SDK가 만드는 outer frame은 빈 컨테이너이고 실제 UI는
 * 그 안의 중첩 iframe(title="금융인증서비스 인증 화면")에 위치할 수 있다.
 * getCertFrame stage 1이 outer frame을 먼저 찾고 바로 반환하면 phone input을
 * 찾지 못해 setup이 멈추는 문제를 이 함수로 해결한다.
 */
async function resolveUiFrame(page: Page, outerFrame: Frame): Promise<CertFrame> {
  // ★ 핵심: 금융인증서 폼(전화번호/PIN 키패드)은 SOCKS5 프록시 경유로
  // outerFrame(fincert.html)에 렌더링되는 데 최대 ~15초가 걸린다.
  // 렌더링 전에 프레임을 확정하면 이후 셀렉터 탐색이 빈 프레임을 대상으로 하므로
  // "visible input/button이 실제로 나타날 때까지" 폴링한다.
  //
  // 폼은 fincert.html 프레임에 직접 렌더링된다(중첩 화면 iframe 없음).
  // 다만 SDK 버전에 따라 중첩 iframe 구조일 수 있으므로 inner iframe도 함께 확인한다.
  const countVisibleUi = () =>
    Array.from(document.querySelectorAll("input, button")).filter(
      (el) => (el as HTMLElement).offsetParent !== null,
    ).length;

  const deadline = Date.now() + 18_000;
  let polls = 0;
  while (Date.now() < deadline) {
    // ① outerFrame 자체에 visible UI가 렌더링됐으면 사용
    const directCount = await outerFrame.evaluate(countVisibleUi).catch(() => 0);
    if (directCount > 0) {
      logger.info({ url: outerFrame.url(), directCount, polls }, "resolveUiFrame: outerFrame UI 사용");
      return outerFrame;
    }

    // ② 중첩 iframe(title*="화면"/"인증")에 UI가 있으면 사용 (구버전 SDK 폴백)
    for (const title of ["화면", "인증"]) {
      try {
        const fl = outerFrame.frameLocator(`iframe[title*="${title}"]`).first();
        if ((await fl.locator("input, button").count()) > 0) {
          logger.info({ parent: outerFrame.url(), title, polls }, "resolveUiFrame: inner iframe UI 사용");
          return fl;
        }
      } catch { /* next */ }
    }

    // ③ page.frames() child frame에 UI가 있으면 사용
    const childFrame = page.frames().find((f) => f.parentFrame() === outerFrame);
    if (childFrame) {
      const childCount = await childFrame.evaluate(countVisibleUi).catch(() => 0);
      if (childCount > 0) {
        logger.info(
          { parent: outerFrame.url(), child: childFrame.url(), childCount, polls },
          "resolveUiFrame: child Frame 사용",
        );
        return childFrame;
      }
    }

    polls++;
    await page.waitForTimeout(1_000);
  }

  // ④ 폴백: outer frame 그대로 반환
  logger.warn({ url: outerFrame.url(), polls }, "resolveUiFrame: UI 미검출(18s) — outerFrame 폴백");
  return outerFrame;
}

/**
 * 금융인증서 내부 frame을 찾는다.
 *
 * --disable-popup-blocking 플래그 필수: YESKEY SDK는 개인용 클릭 후
 * 4user.yeskey.or.kr/fincert/web/v1/fincert.html 을 동적 iframe으로 로드한다.
 *
 * YESKEY SDK 동작 방식:
 *   - 신규 세션: 개인용 클릭 후 새 URL(타임스탬프 포함)로 frame 생성
 *   - 기존 세션 재사용: 이전 타임스탬프 URL의 frame 콘텐츠가 재로드되어 phone 입력 화면으로 전환
 *     (auto-connect 실패 [200005] 이후 frame 자체는 그대로, 콘텐츠만 갱신)
 *
 * 탐색 전략:
 *   1단계 (0~10s): preClickFrameUrls에 없는 신규 YESKEY 개인 frame 탐색
 *   2단계 (10~30s): 기존 YESKEY 개인 frame(/corp/ 제외) 중 visible input/button 보유 frame 탐색
 *   3단계: CSS selector FrameLocator 폴백
 */
async function getCertFrame(page: Page, preClickFrameUrls?: Set<string>): Promise<CertFrame> {
  const POLL_INTERVAL = 500;

  /** 개인용 YESKEY frame인지 판별 — corp 제외 */
  const isPersonalYeskey = (url: string) =>
    url.includes("yeskey.or.kr") &&
    url.includes("fincert") &&
    !url.includes("/corp/");

  // ── 통합 폴링 루프 (최대 22s) ────────────────────────────────────────
  // 신규 URL(preClickFrameUrls에 없음) → 즉시 resolveUiFrame
  // 기존 URL(이미 있음)               → visible UI 확인 후 반환
  // 두 경로를 동시에 매 tick마다 체크해 불필요한 10s 대기를 없앤다.
  const deadline = Date.now() + 22_000;
  while (Date.now() < deadline) {
    const yeskeyFrames = page.frames().filter((f) => isPersonalYeskey(f.url()));

    // 신규 URL: preClickFrameUrls에 없는 frame → resolveUiFrame으로 실제 UI 확인
    for (const f of yeskeyFrames) {
      if (!preClickFrameUrls?.has(f.url())) {
        logger.info({ url: f.url() }, "금융인증서 frame 발견 (신규 URL) — UI frame 결정 중");
        return await resolveUiFrame(page, f);
      }
    }

    // 기존 URL: visible input/button이 있으면 준비 완료
    for (const f of yeskeyFrames) {
      try {
        const hasUi = await f.evaluate(() => {
          const els = document.querySelectorAll("input:not([type=hidden]), button");
          return Array.from(els).filter((el) => (el as HTMLElement).offsetParent !== null).length;
        });
        if (hasUi > 0) {
          logger.info({ url: f.url(), uiCount: hasUi }, "금융인증서 frame 발견 (기존 URL 재활용)");
          return f;
        }
      } catch { /* frame not yet accessible */ }
    }

    await page.waitForTimeout(POLL_INTERVAL);
  }

  logger.warn("YESKEY URL 폴링 실패 — FrameLocator 폴백");

  // ── FrameLocator 폴백 (about:blank outer → yeskey inner 구조) ────────
  // gov.kr 구조: page → iframe(about:blank outer) → iframe(fincert.html inner) → 폼
  const fallbackInnerSels = [
    'iframe[src*="yeskey"]',
    'iframe[src*="fincert"]',
    'iframe',
  ];
  for (const outerSel of ['iframe[src=""]', 'iframe[src*="about"]']) {
    for (const innerSel of fallbackInnerSels) {
      try {
        const inner = page.frameLocator(outerSel).first().frameLocator(innerSel).first();
        await inner
          .locator("input:not([type=hidden]), button")
          .first()
          .waitFor({ state: "visible", timeout: 3_000 });
        logger.info({ outerSel, innerSel }, "금융인증서 frame 발견 (FrameLocator 폴백)");
        return inner;
      } catch { /* try next */ }
    }
  }

  throw new IdCardError("금융인증서 iframe을 찾을 수 없습니다", "PAGE_ERROR");
}

// ---------------------------------------------------------------------------
// 숫자 키패드 입력 (버튼 클릭 방식 — SMS OTP 등 텍스트 버튼용)
// ---------------------------------------------------------------------------
async function enterDigitsViaKeypad(
  frame: CertFrame,
  digits: string,
  page: Page,
): Promise<void> {
  for (const digit of digits) {
    const btn = frame.getByRole("button", { name: digit, exact: true }).first();
    await btn.waitFor({ state: "visible", timeout: DOM_TIMEOUT });
    await btn.click();
    await page.waitForTimeout(120);
  }
}

// ---------------------------------------------------------------------------
// 보안 키패드 OCR — AI 비전으로 숫자 위치 파악 후 좌표 클릭
// 금융인증서 PIN 키패드는 매번 숫자 배치가 랜덤으로 섞임
// ---------------------------------------------------------------------------

const KEYPAD_OCR_PROMPT =
  "Numeric security keypad image. " +
  "Return ONLY a JSON array of each digit button (0-9) with its center as % of image size. " +
  "Format: [{\"d\":\"1\",\"x\":15,\"y\":25},...] " +
  "Skip non-digit buttons (delete, confirm, icons). Output JSON array only, no other text.";

interface DigitPosition { digit: string; cx: number; cy: number; }

function parseDigitPositions(raw: string): DigitPosition[] {
  // 전체 배열 시도
  const arrMatch = raw.match(/\[[\s\S]*\]/);
  if (arrMatch) {
    try {
      const parsed = JSON.parse(arrMatch[0]) as Array<Record<string, unknown>>;
      const result = parsed
        .filter((p) => typeof p === "object" && p !== null)
        .map((p) => {
          // {d, x, y} 또는 {digit, cx, cy} 두 가지 형식 모두 지원
          const digit = String(p["d"] ?? p["digit"] ?? "");
          const cx    = Number(p["x"] ?? p["cx"] ?? 0);
          const cy    = Number(p["y"] ?? p["cy"] ?? 0);
          return { digit, cx, cy };
        })
        .filter((p) => /^\d$/.test(p.digit) && p.cx > 0 && p.cy > 0);
      if (result.length > 0) return result;
    } catch { /* fall through to object extraction */ }
  }

  // 배열 파싱 실패 시 개별 객체 추출 (응답이 잘린 경우 대비)
  const objects: DigitPosition[] = [];
  const objRe = /\{[^}]*"(?:d|digit)"\s*:\s*"(\d)"[^}]*"(?:x|cx)"\s*:\s*([\d.]+)[^}]*"(?:y|cy)"\s*:\s*([\d.]+)[^}]*\}/g;
  const objRe2 = /\{[^}]*"(?:x|cx)"\s*:\s*([\d.]+)[^}]*"(?:y|cy)"\s*:\s*([\d.]+)[^}]*"(?:d|digit)"\s*:\s*"(\d)"[^}]*\}/g;
  let m: RegExpExecArray | null;
  while ((m = objRe.exec(raw)) !== null) {
    objects.push({ digit: m[1]!, cx: Number(m[2]), cy: Number(m[3]) });
  }
  if (objects.length === 0) {
    while ((m = objRe2.exec(raw)) !== null) {
      objects.push({ digit: m[3]!, cx: Number(m[1]), cy: Number(m[2]) });
    }
  }
  if (objects.length > 0) return objects;

  throw new Error("JSON 배열 파싱 실패");
}

async function getKeypadPositionsFromGemini(imgBuf: Buffer): Promise<DigitPosition[]> {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) throw new Error("GEMINI_API_KEY 미설정");
  const b64 = imgBuf.toString("base64");
  const resp = await fetch(`${GEMINI_URL}?key=${apiKey}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      contents: [{ parts: [
        { inline_data: { mime_type: "image/png", data: b64 } },
        { text: KEYPAD_OCR_PROMPT },
      ]}],
      generationConfig: { maxOutputTokens: 1200, temperature: 0 },
    }),
  });
  if (!resp.ok) throw new Error(`Gemini ${resp.status}`);
  const data = await resp.json() as { candidates: Array<{ content: { parts: Array<{ text?: string }> } }> };
  return parseDigitPositions(data.candidates?.[0]?.content?.parts?.[0]?.text ?? "");
}

async function getKeypadPositionsFromOpenAI(imgBuf: Buffer): Promise<DigitPosition[]> {
  const apiKey = process.env.OPENAI_API_KEY;
  if (!apiKey) throw new Error("OPENAI_API_KEY 미설정");
  const b64 = imgBuf.toString("base64");
  const resp = await fetch(OPENAI_URL, {
    method: "POST",
    headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      model: "gpt-4o-mini",
      messages: [{ role: "user", content: [
        { type: "image_url", image_url: { url: `data:image/png;base64,${b64}` } },
        { type: "text", text: KEYPAD_OCR_PROMPT },
      ]}],
      max_tokens: 1200, temperature: 0,
    }),
  });
  if (!resp.ok) throw new Error(`OpenAI ${resp.status}`);
  const data = await resp.json() as { choices: Array<{ message: { content: string } }> };
  return parseDigitPositions(data.choices[0]?.message?.content ?? "");
}

async function getKeypadPositionsFromGroq(imgBuf: Buffer): Promise<DigitPosition[]> {
  const apiKey = process.env.GROQ_API_KEY;
  if (!apiKey) throw new Error("GROQ_API_KEY 미설정");
  const b64 = imgBuf.toString("base64");
  const resp = await fetch(GROQ_URL, {
    method: "POST",
    headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      model: "meta-llama/llama-4-scout-17b-16e-instruct",
      messages: [{ role: "user", content: [
        { type: "image_url", image_url: { url: `data:image/png;base64,${b64}` } },
        { type: "text", text: KEYPAD_OCR_PROMPT },
      ]}],
      max_tokens: 1200, temperature: 0,
    }),
  });
  if (!resp.ok) throw new Error(`Groq ${resp.status}: ${await resp.text().catch(() => "")}`);
  const data = await resp.json() as { choices: Array<{ message: { content: string } }> };
  return parseDigitPositions(data.choices[0]?.message?.content ?? "");
}

async function getKeypadPositionsFromCloudflare(imgBuf: Buffer): Promise<DigitPosition[]> {
  const apiToken = process.env.CLOUDFLARE_API_TOKEN;
  if (!apiToken) throw new Error("CLOUDFLARE_API_TOKEN 미설정");
  const b64 = imgBuf.toString("base64");
  // Cloudflare Workers AI — llama-3.2-11b-vision (OpenAI-호환 포맷)
  const url = cfAiUrl("@cf/meta/llama-3.2-11b-vision-instruct");
  const resp = await fetch(url, {
    method: "POST",
    headers: { Authorization: `Bearer ${apiToken}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      messages: [{ role: "user", content: [
        { type: "image_url", image_url: { url: `data:image/png;base64,${b64}` } },
        { type: "text", text: KEYPAD_OCR_PROMPT },
      ]}],
      max_tokens: 500,
    }),
  });
  if (!resp.ok) throw new Error(`Cloudflare AI ${resp.status}: ${await resp.text().catch(() => "")}`);
  const data = await resp.json() as { result?: { response?: string }; choices?: Array<{ message: { content: string } }> };
  // Cloudflare는 result.response 또는 OpenAI 호환 choices 중 하나를 반환
  const text = data.result?.response ?? data.choices?.[0]?.message?.content ?? "";
  return parseDigitPositions(text);
}

/** 키패드 스크린샷 → AI OCR → {digit→position} 맵 반환
 *  우선순위: Groq(속도) → Gemini(정확도) → Cloudflare(상시 가용) → OpenAI(최종)
 */
async function getKeypadPositionMap(imgBuf: Buffer): Promise<Map<string, DigitPosition>> {
  const fns = [
    getKeypadPositionsFromGroq,     // 가장 빠름
    getKeypadPositionsFromGemini,   // 가장 정확
    getKeypadPositionsFromCloudflare, // API 토큰 상시 가용
    getKeypadPositionsFromOpenAI,   // 최종 폴백
  ];
  let lastErr: unknown;
  for (const fn of fns) {
    try {
      const positions = await fn(imgBuf);
      if (positions.length >= 8) {
        logger.info({ count: positions.length }, "키패드 OCR 성공");
        const map = new Map<string, DigitPosition>();
        for (const p of positions) map.set(p.digit, p);
        return map;
      }
      logger.warn({ count: positions.length }, "키패드 OCR: 숫자 8개 미만 — 다음 AI 시도");
    } catch (e) {
      lastErr = e;
      logger.warn({ err: String(e) }, "키패드 OCR AI 실패 — 다음 시도");
    }
  }
  throw new IdCardError(`키패드 OCR 전 AI 실패: ${String(lastErr)}`, "PIN_ENTRY_FAILED");
}

// 키패드 컨테이너 후보 셀렉터 (우선순위 순)
const KEYPAD_CONTAINER_SELECTORS = [
  '[class*="keypad"]', '[class*="pinpad"]', '[class*="numpad"]',
  '[class*="pin_pad"]', '[class*="key_pad"]',
  '[id*="keypad"]', '[id*="pinpad"]', '[id*="numpad"]',
  "table",
];

/**
 * DOM에서 직접 숫자 버튼 위치를 읽어 {digit→position} 맵 반환.
 * AI OCR 없이 ~5ms 이내 완료. 실패하면 null (OCR 폴백).
 */
async function getKeypadPositionMapFromDom(
  keypadEl: import("playwright").Locator,
): Promise<Map<string, DigitPosition> | null> {
  try {
    const items = await keypadEl.evaluate((el: Element): Array<{ digit: string; cx: number; cy: number }> | null => {
      const parentRect = el.getBoundingClientRect();
      if (parentRect.width === 0 || parentRect.height === 0) return null;

      const results: Array<{ digit: string; cx: number; cy: number }> = [];
      const seen = new Set<Element>();

      // 숫자 버튼 후보 셀렉터 (우선순위 순)
      const sels = [
        'button', 'li', 'td',
        '[role="button"]', '[class*="btn"]', '[class*="key"]',
        '[class*="num"]', 'span', 'a',
      ];

      for (const s of sels) {
        for (const btn of el.querySelectorAll(s)) {
          if (seen.has(btn)) continue;

          // 텍스트 추출 — data 속성 우선, 없으면 textContent
          const raw =
            (btn as HTMLElement).dataset?.value ??
            (btn as HTMLElement).dataset?.key ??
            (btn.textContent ?? '');
          const text = raw.replace(/\s/g, '');

          if (!/^\d$/.test(text)) continue;
          seen.add(btn);

          const rect = btn.getBoundingClientRect();
          if (rect.width === 0 || rect.height === 0) continue;

          const cx = ((rect.left + rect.width / 2 - parentRect.left) / parentRect.width) * 100;
          const cy = ((rect.top + rect.height / 2 - parentRect.top) / parentRect.height) * 100;
          results.push({ digit: text, cx, cy });
        }
        if (results.length >= 10) break;
      }

      return results.length >= 8 ? results : null;
    });

    if (!items) return null;

    const map = new Map<string, DigitPosition>();
    for (const item of items) map.set(item.digit, item);
    logger.info({ count: items.length }, "키패드 DOM 직접 추출 성공 (OCR 우회)");
    return map;
  } catch (e) {
    logger.warn({ err: String(e) }, "키패드 DOM 추출 실패 — OCR 폴백");
    return null;
  }
}

/**
 * 보안 키패드 PIN 입력
 * - DOM 직접 추출(~5ms) 우선, 실패 시 AI OCR 폴백
 * - 키패드가 클릭 후 재셔플될 수 있으므로 매 자리마다 위치 재조회
 * - page.mouse.click()으로 dialog 오버레이 인터셉터 우회
 */
async function enterPinViaOcrKeypad(
  frame: CertFrame,
  digits: string,
  page: Page,
): Promise<void> {
  // ── OCR 폴백용 상태 (TEXT 키패드면 아래 1~3번 경로로 완료되어 사용 안 됨) ──
  let cachedMap: Map<string, DigitPosition> | null = null;
  let mapFingerprint: string | null = null;

  // keypad 컨테이너는 OCR이 실제로 필요할 때만 탐색 (지연 초기화)
  let keypadElResolved = false;
  let keypadEl: import("playwright").Locator | null = null;
  const ensureKeypadEl = async (): Promise<import("playwright").Locator | null> => {
    if (keypadElResolved) return keypadEl;
    keypadElResolved = true;
    for (const sel of KEYPAD_CONTAINER_SELECTORS) {
      try {
        const el = frame.locator(sel).first();
        await el.waitFor({ state: "visible", timeout: 2_000 });
        keypadEl = el;
        return keypadEl;
      } catch { /* 다음 selector */ }
    }
    return null;
  };

  /** keypad 영역 지문 — 재배열 시에만 변한다 */
  const fingerprint = async (): Promise<string | null> => {
    const kEl = await ensureKeypadEl();
    try {
      const buf = kEl ? await kEl.screenshot() : await page.screenshot();
      return createHash("md5").update(buf).digest("hex");
    } catch { return null; }
  };

  /** 재배열 애니메이션이 안정될 때까지 대기 후 스크린샷 반환 (OCR 중간 프레임 방지) */
  const settledKeypadShot = async (): Promise<{ buf: Buffer; fp: string }> => {
    const kEl = await ensureKeypadEl();
    let prev: { buf: Buffer; fp: string } | null = null;
    for (let i = 0; i < 6; i++) {
      const buf = kEl ? await kEl.screenshot() : await page.screenshot();
      const fp = createHash("md5").update(buf).digest("hex");
      if (prev && prev.fp === fp) return { buf, fp };
      prev = { buf, fp };
      await page.waitForTimeout(100);
    }
    return prev!;
  };

  /** OCR 좌표(0~100%)를 실제 픽셀 위치로 변환해 마우스 클릭 */
  const clickAtOcrPos = async (target: DigitPosition): Promise<void> => {
    const kEl = await ensureKeypadEl();
    if (kEl) {
      const box = await kEl.boundingBox();
      if (box) {
        await page.mouse.click(
          box.x + (target.cx / 100) * box.width,
          box.y + (target.cy / 100) * box.height,
        );
        return;
      }
    }
    const vp = page.viewportSize() ?? { width: 1280, height: 720 };
    await page.mouse.click((target.cx / 100) * vp.width, (target.cy / 100) * vp.height);
  };

  // ── 사전 DOM 스캔: 루프 진입 전 한 번에 모든 digit 위치 파악 ──────────────
  // 성공 시 per-digit paths 1~3 의 timeout 낭비(200+300ms×6 = 3s) 완전 제거.
  // YESKEY 보안 키패드(이미지/Canvas)처럼 DOM 스캔 실패 시 → 첫 digit에서 OCR 1회.
  {
    const kElPre = await ensureKeypadEl();
    if (kElPre) {
      const domMap = await getKeypadPositionMapFromDom(kElPre);
      if (domMap && domMap.size >= 8) {
        cachedMap = domMap;
        mapFingerprint = await fingerprint() ?? null;
        logger.info({ digits: domMap.size }, "키패드 DOM 사전 스캔 성공 — OCR/timeout 우회");
      }
    }
    // DOM 스캔 실패 시 cachedMap은 null 유지 → 첫 digit에서 OCR 실행
  }

  for (const digit of digits) {
    // ── 0) 사전 DOM 맵 / OCR 캐시 직접 사용 (빠름) ─────────────────────────
    // 캐시 있으면 paths 1~3 timeout 없이 즉시 클릭.
    if (cachedMap) {
      const curFp = await fingerprint();
      if (curFp !== null && curFp !== mapFingerprint) {
        // 재셔플 감지 → DOM 재스캔, 실패 시 OCR 재실행
        logger.info("키패드 재셔플 감지 — 재스캔");
        cachedMap = null;
        const kElR = await ensureKeypadEl();
        if (kElR) cachedMap = await getKeypadPositionMapFromDom(kElR);
        if (!cachedMap) {
          const shot = await settledKeypadShot();
          cachedMap = await getKeypadPositionMap(shot.buf);
          mapFingerprint = shot.fp;
        } else {
          mapFingerprint = curFp;
        }
      }
      const target = cachedMap?.get(digit);
      if (target) {
        await clickAtOcrPos(target);
        logger.info({ digit, via: "dom-cache" }, "PIN 키패드 클릭");
        await page.waitForTimeout(80);
        continue;
      }
    }

    // ── 1) getByRole 직접 클릭 (100ms timeout) ─────────────────────────────
    try {
      await frame.getByRole("button", { name: digit, exact: true })
        .first().click({ timeout: 100 });
      logger.info({ digit, via: "getByRole" }, "PIN 키패드 클릭");
      await page.waitForTimeout(80);
      continue;
    } catch { /* 다음 경로 */ }

    // ── 2) 공백 포함 버튼명 폴백 (150ms timeout) ───────────────────────────
    try {
      const re = new RegExp(`^\\s*${digit}\\s*$`);
      await frame.locator("button").filter({ hasText: re }).first().click({ timeout: 150 });
      logger.info({ digit, via: "button-regex" }, "PIN 키패드 클릭");
      await page.waitForTimeout(80);
      continue;
    } catch { /* 다음 경로 */ }

    // ── 3) JS evaluate 직접 클릭 (Frame에서만, FrameLocator 불가) ──────────
    if ("evaluate" in frame && typeof (frame as { evaluate?: unknown }).evaluate === "function") {
      try {
        const ok = await (frame as import("playwright").Frame).evaluate((d) => {
          for (const sel of ["button", "td", "li", "[role='button']", "a", "span"]) {
            for (const el of document.querySelectorAll<HTMLElement>(sel)) {
              if ((el.textContent ?? "").trim() === d) {
                const r = el.getBoundingClientRect();
                if (r.width > 0) { el.click(); return true; }
              }
            }
          }
          return false;
        }, digit);
        if (ok) {
          logger.info({ digit, via: "js-evaluate" }, "PIN 키패드 클릭");
          await page.waitForTimeout(80);
          continue;
        }
      } catch { /* 다음 경로 */ }
    }

    // ── 4) DOM dataset 추출 (~5ms) ─────────────────────────────────────────
    let posMap: Map<string, DigitPosition> | null = null;
    const kEl = await ensureKeypadEl();
    if (kEl) posMap = await getKeypadPositionMapFromDom(kEl);

    // ── 5) AI OCR 폴백 (1회 OCR 후 캐시 재사용) ────────────────────────────
    if (!posMap) {
      const curFp = await fingerprint();
      const canReuse = !!cachedMap && !!mapFingerprint && curFp !== null && curFp === mapFingerprint;
      if (cachedMap && !canReuse) {
        logger.info({ reason: curFp === null ? "지문실패" : "재배열" }, "키패드 캐시 무효화 — OCR 재실행");
        cachedMap = null;
      }
      if (!cachedMap) {
        const shot = await settledKeypadShot();
        cachedMap = await getKeypadPositionMap(shot.buf);
        mapFingerprint = shot.fp;
      } else {
        logger.info({ digit }, "키패드 OCR 캐시 재사용");
      }
      posMap = cachedMap;
    }

    const target = posMap.get(digit);
    if (!target) throw new IdCardError(`키패드에서 '${digit}' 위치 미발견`, "PIN_ENTRY_FAILED");
    logger.info({ digit, cx: target.cx, cy: target.cy, via: "ocr" }, "PIN 키패드 클릭");
    await clickAtOcrPos(target);
    await page.waitForTimeout(80);
  }
}

// ---------------------------------------------------------------------------
// 캡차 해결 (Groq → Gemini → OpenAI)
// ---------------------------------------------------------------------------
type CaptchaSolver = "groq" | "gemini" | "cloudflare" | "openai";

async function solveCaptchaWithGroq(imgBuf: Buffer): Promise<string> {
  const apiKey = process.env.GROQ_API_KEY;
  if (!apiKey) throw new IdCardError("GROQ_API_KEY 미설정", "CAPTCHA_FAILED");
  const b64 = imgBuf.toString("base64");
  const resp = await fetch(GROQ_URL, {
    method: "POST",
    headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      model: "meta-llama/llama-4-scout-17b-16e-instruct",
      messages: [{ role: "user", content: [
        { type: "image_url", image_url: { url: `data:image/png;base64,${b64}` } },
        { type: "text", text: CAPTCHA_PROMPT },
      ]}],
      max_tokens: 20, temperature: 0.05,
    }),
  });
  if (!resp.ok) throw new IdCardError(`Groq ${resp.status}`, "CAPTCHA_FAILED");
  const data = (await resp.json()) as { choices: Array<{ message: { content: string } }> };
  return (data.choices[0]?.message?.content ?? "").trim().replace(/[^a-zA-Z0-9]/g, "");
}

async function solveCaptchaWithGemini(imgBuf: Buffer): Promise<string> {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) throw new IdCardError("GEMINI_API_KEY 미설정", "CAPTCHA_FAILED");
  const b64 = imgBuf.toString("base64");
  const resp = await fetch(`${GEMINI_URL}?key=${apiKey}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      contents: [{ parts: [
        { inline_data: { mime_type: "image/png", data: b64 } },
        { text: CAPTCHA_PROMPT },
      ]}],
      generationConfig: { maxOutputTokens: 20, temperature: 0.05 },
    }),
  });
  if (!resp.ok) throw new IdCardError(`Gemini ${resp.status}`, "CAPTCHA_FAILED");
  const data = (await resp.json()) as {
    candidates: Array<{ content: { parts: Array<{ text?: string }> } }>;
  };
  return (data.candidates?.[0]?.content?.parts?.[0]?.text ?? "").trim().replace(/[^a-zA-Z0-9]/g, "");
}

async function solveCaptchaWithCloudflare(imgBuf: Buffer): Promise<string> {
  const apiToken = process.env.CLOUDFLARE_API_TOKEN;
  if (!apiToken) throw new IdCardError("CLOUDFLARE_API_TOKEN 미설정", "CAPTCHA_FAILED");
  const b64 = imgBuf.toString("base64");
  const url = cfAiUrl("@cf/meta/llama-3.2-11b-vision-instruct");
  const resp = await fetch(url, {
    method: "POST",
    headers: { Authorization: `Bearer ${apiToken}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      messages: [{ role: "user", content: [
        { type: "image_url", image_url: { url: `data:image/png;base64,${b64}` } },
        { type: "text", text: CAPTCHA_PROMPT },
      ]}],
      max_tokens: 20,
    }),
  });
  if (!resp.ok) throw new IdCardError(`Cloudflare AI ${resp.status}`, "CAPTCHA_FAILED");
  const data = (await resp.json()) as { result?: { response?: string }; choices?: Array<{ message: { content: string } }> };
  const text = data.result?.response ?? data.choices?.[0]?.message?.content ?? "";
  return text.trim().replace(/[^a-zA-Z0-9]/g, "");
}

async function solveCaptchaWithOpenAI(imgBuf: Buffer): Promise<string> {
  const apiKey = process.env.OPENAI_API_KEY;
  if (!apiKey) throw new IdCardError("OPENAI_API_KEY 미설정", "CAPTCHA_FAILED");
  const b64 = imgBuf.toString("base64");
  const resp = await fetch(OPENAI_URL, {
    method: "POST",
    headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      model: "gpt-4o-mini",
      messages: [{ role: "user", content: [
        { type: "image_url", image_url: { url: `data:image/png;base64,${b64}` } },
        { type: "text", text: CAPTCHA_PROMPT },
      ]}],
      max_tokens: 20, temperature: 0.05,
    }),
  });
  if (!resp.ok) throw new IdCardError(`OpenAI ${resp.status}`, "CAPTCHA_FAILED");
  const data = (await resp.json()) as { choices: Array<{ message: { content: string } }> };
  return (data.choices[0]?.message?.content ?? "").trim().replace(/[^a-zA-Z0-9]/g, "");
}

/** 캡차 해결 — 우선순위: Groq(빠름) → Cloudflare(상시 가용) → Gemini → OpenAI */
async function solveCaptcha(imgBuf: Buffer, solver: CaptchaSolver): Promise<string> {
  if (solver === "gemini")     return solveCaptchaWithGemini(imgBuf);
  if (solver === "cloudflare") return solveCaptchaWithCloudflare(imgBuf);
  if (solver === "openai")     return solveCaptchaWithOpenAI(imgBuf);
  return solveCaptchaWithGroq(imgBuf);
}

function nextSolver(s: CaptchaSolver): CaptchaSolver {
  if (s === "groq")       return "cloudflare";
  if (s === "cloudflare") return "gemini";
  if (s === "gemini")     return "openai";
  return "groq";
}

async function screenshotCaptcha(page: Page): Promise<Buffer> {
  const candidates = [
    "img[id*='captcha' i]", "img[class*='captcha' i]", "img[src*='captcha' i]",
    ".captcha img", "#captchaArea img",
  ];
  for (const sel of candidates) {
    try {
      const el = page.locator(sel).first();
      await el.waitFor({ state: "visible", timeout: 3_000 });
      return await el.screenshot();
    } catch { /* try next */ }
  }
  // 폴백: 입력란 주변 스크린샷
  try {
    const inputEl = page.getByRole("textbox", { name: "입력확인" }).first();
    const box = await inputEl.boundingBox();
    if (box) {
      return await page.screenshot({
        clip: { x: Math.max(0, box.x - 160), y: Math.max(0, box.y - 80), width: 220, height: 80 },
      });
    }
  } catch { /* ignore */ }
  throw new IdCardError("캡차 이미지를 찾을 수 없습니다", "CAPTCHA_FAILED");
}

// ---------------------------------------------------------------------------
// gov.kr 결과 파싱
// ---------------------------------------------------------------------------
async function parseResult(page: Page): Promise<{ verified: boolean; message: string }> {
  const body = await page.evaluate("document.body.innerText").catch(() => "") as string;
  if (body.includes("입력하신 내용은 등록된 내용과 일치합니다"))
    return { verified: true,  message: "입력하신 내용은 등록된 내용과 일치합니다" };
  if (body.includes("일치하지 않습니다"))
    return { verified: false, message: "입력하신 내용이 등록된 내용과 일치하지 않습니다" };
  return { verified: false, message: `알 수 없는 응답: ${body.slice(0, 200)}` };
}

// ---------------------------------------------------------------------------
// gov.kr 초기 진입 (공통)
// ---------------------------------------------------------------------------
/**
 * 현재 페이지(이미 gov.kr 진위확인 URL)에서 금융인증서 → 개인용 클릭까지 수행.
 * goto 없이 클릭만 담당. 고정 sleep 대신 다음 요소 waitFor로 event-driven 진행.
 * 반환값: 개인용 클릭 직전 frame URL Set (getCertFrame의 stale 프레임 제외용)
 */
async function clickThroughYeskeyLinks(page: Page): Promise<Set<string>> {
  const certBtn = page.getByRole("button", { name: "인증서 인증하고 진위 확인하기" });
  await certBtn.waitFor({ state: "visible", timeout: 10_000 });
  await certBtn.click();

  const certLink = page.getByRole("link", { name: "금융인증서" });
  await certLink.waitFor({ state: "visible", timeout: 5_000 });
  await certLink.click();

  const personalLink = page.getByRole("link", { name: "개인용" });
  await personalLink.waitFor({ state: "visible", timeout: 5_000 });
  const preClickFrameUrls = new Set(page.frames().map((f) => f.url()));
  await personalLink.click();
  // YESKEY SDK가 개인용 클릭 후 인증 frame 콘텐츠를 로드/재로드할 시간.
  // 이 settle 대기를 제거하면 getCertFrame이 콘텐츠 전환 전 frame을 잡아
  // PIN 키패드가 렌더되기 전 상태를 반환해 실패한다(레이스).
  await page.waitForTimeout(1_500);

  return preClickFrameUrls;
}

/**
 * gov.kr 접속 후 금융인증서 → 개인용 클릭까지 수행 (setupRequest 전용).
 * verifyIdCard는 세션 재사용 체크 때문에 goto를 직접 수행하고 clickThroughYeskeyLinks를 호출.
 */
async function navigateToGovKrFinancialCert(page: Page): Promise<Set<string>> {
  await page.goto(GOVKR_URL, { waitUntil: "domcontentloaded", timeout: NAV_TIMEOUT });
  return clickThroughYeskeyLinks(page);
}

// ============================================================
// ── SETUP 흐름 ─────────────────────────────────────────────
// ============================================================

interface SetupLiveSession {
  page: Page;
  context: BrowserContext;
  expiresAt: Date;
}
let _setupSession: SetupLiveSession | null = null;

/** SMS OTP 자동 수신 콜백 — SMS webhook이 OTP를 받으면 호출 */
let _pendingOtpCallback: ((otp: string) => void) | null = null;

/**
 * SMS webhook에서 호출 — 금융인증서 setup 세션이 대기 중일 때
 * 수신된 6자리 OTP를 자동으로 setupConfirm에 전달한다.
 * @returns true: 자동 confirm 시작됨, false: 대기 세션 없음
 */
export function notifyFinauthOtp(otp: string): boolean {
  if (!_pendingOtpCallback || !_setupSession || new Date() >= _setupSession.expiresAt) {
    return false;
  }
  logger.info({ otp }, "금융인증서 OTP SMS 자동 수신 — setupConfirm 자동 시작");
  const cb = _pendingOtpCallback;
  _pendingOtpCallback = null;
  cb(otp);
  return true;
}

/** 최초 인증서 등록 요청 — SMS OTP 발송 단계 */
export async function setupRequest(): Promise<void> {
  if (_setupSession && new Date() < _setupSession.expiresAt) {
    throw new IdCardError("이미 진행 중인 설정 세션이 있습니다. setupConfirm()으로 OTP를 입력하세요.", "SETUP_IN_PROGRESS");
  }
  // 기존 만료 세션 정리
  if (_setupSession) {
    await _setupSession.context.close().catch(() => {});
    _setupSession = null;
  }

  const phone     = process.env.FINAUTH_PHONE;
  const birthdate = process.env.FINAUTH_BIRTHDATE;
  const name      = process.env.FINAUTH_NAME;
  if (!phone || !birthdate || !name) {
    throw new IdCardError("FINAUTH_PHONE / FINAUTH_BIRTHDATE / FINAUTH_NAME 환경변수 미설정", "FAILED");
  }

  const { page, context: ctx } = await openPersistentPage();

  try {
    const preClickFrameUrls = await navigateToGovKrFinancialCert(page);
    const frame = await getCertFrame(page, preClickFrameUrls);

    // ── 디버깅: 프레임 내 모든 input 목록을 로그로 출력 ──────────────────
    try {
      const inputs = await frame.locator("input").evaluateAll((els) =>
        els.map((el) => ({
          id:          el.id,
          name:        (el as HTMLInputElement).name,
          type:        (el as HTMLInputElement).type,
          placeholder: (el as HTMLInputElement).placeholder,
          maxlength:   (el as HTMLInputElement).maxLength,
          visible:     el.getBoundingClientRect().width > 0,
        }))
      );
      logger.info({ inputs }, "금융인증서 setup: 프레임 input 목록");
    } catch (debugErr) {
      logger.warn({ err: String(debugErr) }, "금융인증서 setup: input 목록 로깅 실패");
    }

    // 전화번호 입력 — 각 selector를 순서대로 개별 시도
    // ※ input[type="tel"]는 생년월일(CLOUD_ID_3)도 해당되므로 단독으로 사용하지 않는다.
    //   대신 tel 타입 중 생년월일 placeholder가 없는 것을 명시적으로 필터링.
    const PHONE_SELECTOR_LIST = [
      // Playwright 녹화 기준 실제 placeholder: "예) 010 - 1234 - 5678"
      'input[placeholder*="1234"]',
      'input[placeholder*="010"]',
      'input[placeholder*="핸드폰"]',
      'input[placeholder*="휴대폰"]',
      'input[placeholder*="휴대전화"]',
      'input[name*="phone"]',
      'input[name*="Phone"]',
      'input[name*="mobile"]',
      'input[name*="Mobile"]',
      'input[name*="mphone"]',
      // tel 타입이지만 생년월일 placeholder가 아닌 것
      'input[type="tel"]:not([placeholder*="1900"]):not([placeholder*="년"]):not([placeholder*="생년"])',
      'input[maxlength="11"]',
      'input[maxlength="13"]',
    ];
    let phoneInput = null as ReturnType<typeof frame.locator> | null;
    let phoneSelector = "";
    for (const sel of PHONE_SELECTOR_LIST) {
      try {
        const candidate = frame.locator(sel).first();
        await candidate.waitFor({ state: "visible", timeout: 3_000 });
        phoneInput = candidate;
        phoneSelector = sel;
        logger.info({ selector: sel }, "전화번호 input 선택");
        break;
      } catch { /* 다음 selector 시도 */ }
    }
    if (!phoneInput) {
      logger.warn("전화번호 input selector 실패 — 이름 다음 visible tel input 시도");
      phoneSelector = 'input[type="tel"]';
      phoneInput = frame.locator(phoneSelector).last();
      await phoneInput.waitFor({ state: "visible", timeout: 5_000 });
    }

    const phonePlain = phone.replace(/-/g, "");

    /** 전화번호 입력 후 실제 값 검증 — 입력 마스크가 포맷을 바꿀 수 있으므로 숫자만 추출해서 비교 */
    const verifyPhoneValue = async (): Promise<boolean> => {
      const val = await phoneInput!.inputValue().catch(() => "");
      const digits = val.replace(/\D/g, "");
      logger.info({ raw: val, digits }, "전화번호 입력 값 확인");
      return digits === phonePlain;
    };

    // ── 방법 A: click + pressSequentially (실제 키 이벤트) ──────────────────
    logger.info("전화번호 입력 방법 A: pressSequentially");
    await phoneInput.click();
    await page.waitForTimeout(200);
    // 기존 값 초기화
    await phoneInput.press("Control+a");
    await phoneInput.press("Delete");
    await page.waitForTimeout(100);
    await phoneInput.pressSequentially(phonePlain, { delay: 60 });
    await page.waitForTimeout(400);

    if (!await verifyPhoneValue()) {
      // ── 방법 B: React nativeInputValueSetter ────────────────────────────
      logger.warn("방법 A 실패 — 방법 B: React nativeInputValueSetter + input/change 이벤트");
      await (frame as import("playwright").Frame).evaluate(({ sel, val }: { sel: string; val: string }) => {
        const el = document.querySelector(sel) as HTMLInputElement | null;
        if (!el) throw new Error("phone input not found: " + sel);
        el.focus();
        const nativeSetter = Object.getOwnPropertyDescriptor(
          window.HTMLInputElement.prototype, "value"
        )?.set;
        nativeSetter?.call(el, val);
        el.dispatchEvent(new Event("input",  { bubbles: true }));
        el.dispatchEvent(new Event("change", { bubbles: true }));
        el.dispatchEvent(new KeyboardEvent("keyup", { bubbles: true }));
      }, { sel: phoneSelector, val: phonePlain });
      await page.waitForTimeout(400);

      if (!await verifyPhoneValue()) {
        // ── 방법 C: fill() ───────────────────────────────────────────────
        logger.warn("방법 B 실패 — 방법 C: fill()");
        await phoneInput.fill("");
        await page.waitForTimeout(100);
        await phoneInput.fill(phonePlain);
        await page.waitForTimeout(400);

        if (!await verifyPhoneValue()) {
          // ── 방법 D: 한 글자씩 + 각각 input/change 이벤트 ─────────────
          logger.warn("방법 C 실패 — 방법 D: 글자별 JS 이벤트");
          await (frame as import("playwright").Frame).evaluate((sel: string) => {
            const el = document.querySelector(sel) as HTMLInputElement | null;
            if (el) {
              const nativeSetter = Object.getOwnPropertyDescriptor(
                window.HTMLInputElement.prototype, "value"
              )?.set;
              nativeSetter?.call(el, "");
              el.dispatchEvent(new Event("input", { bubbles: true }));
            }
          }, phoneSelector);
          for (const ch of phonePlain) {
            await (frame as import("playwright").Frame).evaluate(({ sel, ch: c }: { sel: string; ch: string }) => {
              const el = document.querySelector(sel) as HTMLInputElement | null;
              if (!el) return;
              const nativeSetter = Object.getOwnPropertyDescriptor(
                window.HTMLInputElement.prototype, "value"
              )?.set;
              nativeSetter?.call(el, el.value + c);
              el.dispatchEvent(new KeyboardEvent("keydown",  { key: c, bubbles: true }));
              el.dispatchEvent(new KeyboardEvent("keypress", { key: c, bubbles: true }));
              el.dispatchEvent(new Event("input",            { bubbles: true }));
              el.dispatchEvent(new KeyboardEvent("keyup",    { key: c, bubbles: true }));
            }, { sel: phoneSelector, ch });
            await page.waitForTimeout(60);
          }
          await page.waitForTimeout(400);

          if (!await verifyPhoneValue()) {
            const finalVal = await phoneInput.inputValue().catch(() => "");
            throw new IdCardError(
              `전화번호 입력 실패: 모든 방법 시도 후 값="${finalVal}"`,
              "FAILED",
            );
          }
          logger.info("전화번호 입력 방법 D 성공");
        } else { logger.info("전화번호 입력 방법 C 성공"); }
      } else { logger.info("전화번호 입력 방법 B 성공"); }
    } else { logger.info("전화번호 입력 방법 A 성공"); }

    logger.info({ phone: phonePlain.slice(0, 3) + "****" }, "전화번호 입력 완료");

    // 생년월일 입력 — 여러 selector 시도
    const BIRTH_SELECTORS = [
      'input[placeholder*="1900"]',
      'input[placeholder*="생년월일"]',
      'input[name*="birth"]',
      'input[name*="Birth"]',
    ];
    const birthInput = frame.locator(BIRTH_SELECTORS.join(", ")).first();
    await birthInput.waitFor({ state: "visible", timeout: DOM_TIMEOUT });
    await birthInput.click();
    await birthInput.pressSequentially(birthdate, { delay: 50 });

    // 이름 입력 — 여러 selector 시도
    const NAME_SELECTORS = [
      'input[placeholder*="홍길동"]',
      'input[placeholder*="이름"]',
      'input[placeholder*="성명"]',
      'input[name*="name"]',
      'input[name*="Name"]',
      'input[name*="userName"]',
    ];
    const nameInput = frame.locator(NAME_SELECTORS.join(", ")).first();
    await nameInput.waitFor({ state: "visible", timeout: DOM_TIMEOUT });
    await nameInput.click();
    await nameInput.pressSequentially(name, { delay: 50 });

    // "다음부터 본인인증 생략하기" 체크
    await frame.getByText("다음부터 본인인증 생략하기").click();
    await page.waitForTimeout(300);

    // 문자인증 클릭 — button role이 아닐 수 있으므로 여러 방법 시도
    // Playwright 녹화: getByText('다음부터 본인인증 생략하기문자인증ARS').click()
    const SMS_METHOD_SELECTORS = [
      () => frame.getByText("문자인증").first().click({ timeout: 5_000 }),
      () => frame.getByRole("button", { name: "문자인증" }).first().click({ timeout: 5_000 }),
      () => frame.locator("[class*='sms'], [id*='sms'], [class*='SMS'], [id*='SMS']").first().click({ timeout: 3_000 }),
      () => frame.locator("text=문자인증").first().click({ timeout: 3_000 }),
    ];
    let smsClicked = false;
    for (const tryClick of SMS_METHOD_SELECTORS) {
      try {
        await tryClick();
        smsClicked = true;
        logger.info("문자인증 클릭 성공");
        break;
      } catch { /* 다음 방법 시도 */ }
    }
    if (!smsClicked) {
      throw new IdCardError("문자인증 버튼/링크를 찾을 수 없습니다", "PAGE_ERROR");
    }
    await page.waitForTimeout(700);

    // 문자인증 클릭 후 PIN 키패드가 나타나는 경우 OCR로 PIN 입력
    // (Playwright 녹화: 문자인증 선택 직후 보안 키패드로 6자리 입력)
    const pin = process.env.FINAUTH_PIN;
    if (pin && /^\d{6}$/.test(pin)) {
      // 키패드 컨테이너 존재 여부로 감지 (이미지 키패드는 button role이 없을 수 있음)
      let keypadDetected = false;
      for (const sel of KEYPAD_CONTAINER_SELECTORS) {
        try {
          await frame.locator(sel).first().waitFor({ state: "visible", timeout: 2_500 });
          keypadDetected = true;
          break;
        } catch { /* 다음 */ }
      }
      if (keypadDetected) {
        logger.info("문자인증 후 PIN 키패드 감지 — OCR PIN 입력");
        await enterPinViaOcrKeypad(frame, pin, page);
        try {
          await frame.getByRole("button", { name: "확인" }).first().click({ timeout: 2_000 });
        } catch { /* 없으면 skip */ }
        await page.waitForTimeout(1_000);
      } else {
        logger.info("문자인증 후 PIN 키패드 없음 — 스킵");
      }
    }

    // 세션 보관 (5분 TTL)
    _setupSession = { page, context: ctx, expiresAt: new Date(Date.now() + 5 * 60 * 1000) };
    logger.info("금융인증서 setup: SMS 발송 완료, OTP 대기 중");

    // SMS 수신 시 자동 confirm: SMS webhook이 OTP를 수신하면 notifyFinauthOtp()가
    // 이 콜백을 호출하고 setupConfirm이 백그라운드에서 자동 실행됨.
    // (최초 1회: SMS receiver 앱이 OTP를 전달하면 수동 API 호출 불필요)
    _pendingOtpCallback = (otp: string) => {
      setupConfirm(otp)
        .then(() => logger.info("금융인증서 자동 OTP confirm 완료"))
        .catch((e: unknown) => logger.error({ err: String(e) }, "금융인증서 자동 OTP confirm 실패"));
    };
  } catch (e) {
    await ctx.close().catch(() => {});
    throw e;
  }
}

/** 최초 인증서 등록 완료 — SMS OTP 입력 + PIN 설정 */
export async function setupConfirm(smsOtp: string): Promise<void> {
  if (!_setupSession || new Date() >= _setupSession.expiresAt) {
    await _setupSession?.context.close().catch(() => {});
    _setupSession = null;
    throw new IdCardError("진행 중인 설정 세션이 없거나 만료됐습니다. setupRequest()부터 다시 시작하세요.", "NO_SETUP_SESSION");
  }

  const pin = process.env.FINAUTH_PIN;
  if (!pin || !/^\d{6}$/.test(pin)) {
    throw new IdCardError("FINAUTH_PIN 환경변수 미설정 또는 6자리 숫자가 아님", "FAILED");
  }

  const { page, context } = _setupSession;
  _pendingOtpCallback = null; // 수동 confirm 호출이므로 자동 콜백 해제

  try {
    // setupConfirm은 setupRequest에서 이미 YESKEY frame이 로드된 상태이므로
    // preClickFrameUrls 없이 현재 존재하는 YESKEY frame을 그대로 사용한다.
    const frame = await getCertFrame(page);

    // SMS OTP 입력 (텍스트 버튼 방식 — OTP는 일반 버튼)
    logger.info({ otp: smsOtp }, "금융인증서 setup: SMS OTP 입력");
    await enterDigitsViaKeypad(frame, smsOtp, page);
    await frame.getByRole("button", { name: "확인" }).click();
    await page.waitForTimeout(2_000);

    // ── 기존 인증서 카드 감지 (Playwright 녹화 기준) ─────────────────────
    // 재등록 시 YESKEY 서버에 인증서가 남아 있으면 OTP 확인 후 바로
    // "홍길동님의 금융인증서유효기간YYYY-MM-DD" 카드가 나타남.
    // 해당 카드를 클릭해야 PIN 입력 화면으로 진행된다.
    try {
      const certCard = frame.locator(':text("유효기간")').first();
      await certCard.waitFor({ state: "visible", timeout: 4_000 });
      logger.info("기존 금융인증서 카드 감지 — 클릭 후 PIN 단계로 진행");
      await certCard.click();
      await page.waitForTimeout(1_000);
    } catch {
      logger.info("기존 인증서 카드 없음 — 신규 등록 PIN 설정 플로우");
    }

    // PIN 첫 번째 입력 (보안 키패드 OCR)
    logger.info("금융인증서 setup: PIN 첫 번째 입력 (OCR)");
    await enterPinViaOcrKeypad(frame, pin, page);
    try {
      await frame.getByRole("button", { name: "확인" }).click({ timeout: 3_000 });
    } catch { /* 자동 진행하는 경우 */ }
    await page.waitForTimeout(1_500);

    // PIN 두 번째 입력 — 신규 등록 시만 필요 (키패드 재출현 여부로 감지)
    // 기존 인증서 재활용 시에는 키패드가 다시 나타나지 않으므로 스킵
    let secondPinNeeded = false;
    {
      // 숫자 버튼이 다시 나타나면 2차 입력 필요 (button|td|li 모두 시도)
      const digitSels = ["button", "td", "li", "[role='button']"];
      for (const sel of digitSels) {
        try {
          await frame
            .locator(sel)
            .filter({ hasText: /^[0-9]$/ })
            .first()
            .waitFor({ state: "visible", timeout: sel === digitSels[0] ? 3_500 : 800 });
          secondPinNeeded = true;
          break;
        } catch { /* 다음 셀렉터 */ }
      }
    }

    if (secondPinNeeded) {
      logger.info("금융인증서 setup: PIN 확인 입력 (2차, 신규 등록)");
      await enterPinViaOcrKeypad(frame, pin, page);
      try {
        await frame.getByRole("button", { name: "확인" }).click({ timeout: 3_000 });
      } catch { /* 마지막 확인 없는 경우 */ }
      await page.waitForTimeout(2_000);
    } else {
      logger.info("금융인증서 setup: PIN 2차 불필요 (기존 인증서 재활용 — 1회 완료)");
      await page.waitForTimeout(2_000);
    }

    logger.info({ profileDir: getProfileDir() }, "금융인증서 setup 완료 — 프로필 저장됨");

    // Object Storage에 백업 (컨테이너 재시작 대비)
    backupProfileToStorage(getProfileDir()).catch((e) => {
      logger.error({ err: String(e) }, "금융인증서 프로필 Object Storage 백업 실패");
    });
  } finally {
    await context.close().catch(() => {});
    _setupSession = null;
  }
}

/**
 * 수동 완료 처리 — VNC에서 PIN을 직접 클릭해 인증서가 저장된 경우
 * setupConfirm()을 거치지 않고 세션을 종료하고 프로필을 백업한다.
 */
export async function completeManualSetup(): Promise<void> {
  if (!_setupSession) {
    throw new IdCardError(
      "진행 중인 설정 세션이 없습니다. 이미 완료됐거나 세션이 만료됐을 수 있습니다.",
      "NO_SETUP_SESSION",
    );
  }
  const { context } = _setupSession;
  _pendingOtpCallback = null;
  try {
    logger.info({ profileDir: getProfileDir() }, "금융인증서 수동 완료 처리 — 프로필 백업");
    backupProfileToStorage(getProfileDir()).catch((e) => {
      logger.error({ err: String(e) }, "금융인증서 프로필 Object Storage 백업 실패 (수동 완료)");
    });
  } finally {
    await context.close().catch(() => {});
    _setupSession = null;
  }
}

/** 설정 세션이 활성화되어 있는지 확인 */
export function getSetupSessionStatus(): "active" | "expired" | "none" {
  if (!_setupSession) return "none";
  if (new Date() >= _setupSession.expiresAt) return "expired";
  return "active";
}

/** 금융인증서 프로필이 이미 저장되어 있는지 확인 */
export function isProfileSetup(): boolean {
  const profileDir = getProfileDir();
  return existsSync(profileDir) && existsSync(join(profileDir, "Default"));
}

/**
 * 금융인증서 프로필을 초기화한다 (재등록용).
 * 실행 중인 세션을 종료하고 로컬 프로필 디렉터리를 삭제한다.
 * Object Storage 백업은 다음 등록 완료 시 덮어쓴다.
 */
export async function resetSetup(): Promise<void> {
  // 진행 중인 세션 종료
  if (_setupSession) {
    await _setupSession.context.close().catch(() => {});
    _setupSession = null;
  }
  _pendingOtpCallback = null;
  // 로컬 프로필 삭제
  const profileDir = getProfileDir();
  rmSync(profileDir, { recursive: true, force: true });
  logger.info({ profileDir }, "금융인증서 프로필 초기화 완료 (재등록 준비)");
}

/**
 * 현재 setup 세션 페이지의 스크린샷을 PNG Buffer로 반환한다.
 * 세션이 없으면 null을 반환한다.
 */
export async function takeSetupScreenshot(): Promise<Buffer | null> {
  if (!_setupSession || new Date() >= _setupSession.expiresAt) return null;
  try {
    const buf = await _setupSession.page.screenshot({ type: "png", fullPage: false });
    return buf;
  } catch {
    return null;
  }
}

const SCREEN_CODE_PROMPT = `This is a screenshot of a Korean financial certificate (금융인증서/YESKEY) registration page.
Look for a verification/authentication code that the user must reply with via SMS.
It is typically a 4-8 digit number shown prominently on screen, often labeled "인증번호", "확인코드", "회신번호", or similar.
Reply with ONLY the digits of that code. If you cannot find such a code, reply with exactly: NOT_FOUND`;

/**
 * 현재 setup 페이지 스크린샷을 Groq Vision으로 OCR하여 화면 인증번호를 추출한다.
 * @returns { code: string } 또는 { code: null, reason: string }
 */
export async function extractScreenCode(): Promise<{ code: string | null; reason?: string; imageB64?: string }> {
  const buf = await takeSetupScreenshot();
  if (!buf) return { code: null, reason: "활성 세션 없음" };

  const b64 = buf.toString("base64");

  // Groq Vision 시도
  const groqKey = process.env.GROQ_API_KEY;
  if (groqKey) {
    try {
      const resp = await fetch("https://api.groq.com/openai/v1/chat/completions", {
        method: "POST",
        headers: { Authorization: `Bearer ${groqKey}`, "Content-Type": "application/json" },
        body: JSON.stringify({
          model: "meta-llama/llama-4-scout-17b-16e-instruct",
          messages: [{ role: "user", content: [
            { type: "image_url", image_url: { url: `data:image/png;base64,${b64}` } },
            { type: "text", text: SCREEN_CODE_PROMPT },
          ]}],
          max_tokens: 50, temperature: 0,
        }),
      });
      if (resp.ok) {
        const data = await resp.json() as { choices: Array<{ message: { content: string } }> };
        const raw = (data.choices[0]?.message?.content ?? "").trim();
        if (raw !== "NOT_FOUND" && /\d{4,8}/.test(raw)) {
          const match = raw.match(/\d{4,8}/);
          if (match) {
            logger.info({ code: match[0] }, "화면 인증번호 OCR(Groq) 성공");
            return { code: match[0], imageB64: b64 };
          }
        }
        return { code: null, reason: "화면에서 인증번호를 찾지 못했습니다", imageB64: b64 };
      }
      logger.warn({ status: resp.status }, "Groq Vision 화면 OCR 실패");
    } catch (e) {
      logger.warn({ err: String(e) }, "Groq Vision 화면 OCR 예외");
    }
  }

  // Cloudflare AI 폴백
  const cfToken = process.env.CLOUDFLARE_API_TOKEN;
  const cfAccount = process.env.CLOUDFLARE_ACCOUNT_ID;
  if (cfToken && cfAccount) {
    try {
      const url = `https://api.cloudflare.com/client/v4/accounts/${cfAccount}/ai/run/@cf/meta/llama-3.2-11b-vision-instruct`;
      const resp = await fetch(url, {
        method: "POST",
        headers: { Authorization: `Bearer ${cfToken}`, "Content-Type": "application/json" },
        body: JSON.stringify({
          messages: [{ role: "user", content: [
            { type: "image_url", image_url: { url: `data:image/png;base64,${b64}` } },
            { type: "text", text: SCREEN_CODE_PROMPT },
          ]}],
          max_tokens: 50,
        }),
      });
      if (resp.ok) {
        const data = await resp.json() as { result?: { response?: string }; choices?: Array<{ message: { content: string } }> };
        const raw = (data.result?.response ?? data.choices?.[0]?.message?.content ?? "").trim();
        if (raw !== "NOT_FOUND" && /\d{4,8}/.test(raw)) {
          const match = raw.match(/\d{4,8}/);
          if (match) {
            logger.info({ code: match[0] }, "화면 인증번호 OCR(Cloudflare) 성공");
            return { code: match[0], imageB64: b64 };
          }
        }
        return { code: null, reason: "화면에서 인증번호를 찾지 못했습니다", imageB64: b64 };
      }
    } catch (e) {
      logger.warn({ err: String(e) }, "Cloudflare AI 화면 OCR 예외");
    }
  }

  return { code: null, reason: "GROQ_API_KEY / CLOUDFLARE_API_TOKEN 미설정", imageB64: b64 };
}

// ============================================================
// ── 일반 인증 흐름 ──────────────────────────────────────────
// ============================================================

export interface IdCardParams {
  name:      string;
  rrnFront:  string; // 주민번호 앞 6자리
  rrnBack:   string; // 주민번호 뒤 7자리
  issueDate: string; // 발급일자 YYYYMMDD
}

export interface IdCardResult {
  verified: boolean;
  message:  string;
}

/**
 * 금융인증서 기반 주민등록증 진위확인
 * 사전 조건: setupRequest() + setupConfirm() 완료 (프로필 저장된 상태)
 */
export async function verifyIdCard(
  params: IdCardParams,
  onStep?: (step: string) => void,
  sessionId?: string,
): Promise<IdCardResult> {
  const { name, rrnFront, rrnBack, issueDate } = params;
  const pin = process.env.FINAUTH_PIN;
  if (!pin || !/^\d{6}$/.test(pin)) {
    throw new IdCardError("FINAUTH_PIN 환경변수 미설정 또는 6자리 숫자가 아님", "FAILED");
  }

  const step = (s: string) => { logger.info({ step: s }, "IdCard step"); onStep?.(s); };

  step("브라우저 시작 중");
  // NOTE: headless:true 는 사용 금지. YESKEY(금융인증서) SDK는 window.open() 팝업/동적
  // iframe으로 PIN 서명 UI를 로드하는데, headless 모드에서는 팝업이 실제 창을 만들지
  // 못해 PIN 입력 후 서명 완료가 silently 멈춘다(성명 폼으로 진행 안 됨).
  // → 기본값(개발: Xvfb headless:false / 운영: headless:true) 사용.
  const { page, context: ctx } = await openPersistentPage();
  if (sessionId) startCapture(sessionId, page);

  // ── (디버그) 네트워크 캡처: FINAUTH_NETLOG=1 일 때만 활성 ──────────
  // gov.kr/YESKEY가 호출하는 내부 JSON API를 역추적해 HTTP-only 최적화 가능성 분석용.
  const netEntries: Array<Record<string, unknown>> = [];
  if (process.env.FINAUTH_NETLOG === "1") {
    ctx.on("response", (resp) => {
      void (async () => {
        try {
          const req = resp.request();
          const rt = req.resourceType();
          if (!["xhr", "fetch", "document"].includes(rt)) return;
          const ct = resp.headers()["content-type"] ?? "";
          let body = "";
          if (ct.includes("json") || ct.includes("text") || ct.includes("xml")) {
            body = (await resp.text().catch(() => "")).slice(0, 800);
          }
          netEntries.push({
            method: req.method(), url: resp.url(), status: resp.status(),
            rt, ct, post: req.postData()?.slice(0, 500) ?? null, body,
          });
        } catch { /* ignore */ }
      })();
    });
  }

  try {
    // ── 1. gov.kr 접속 (세션 재사용 체크 포함) ───────────────────────
    step("gov.kr 접속 중");
    await page.goto(GOVKR_URL, { waitUntil: "domcontentloaded", timeout: NAV_TIMEOUT });

    // launchPersistentContext(userDataDir)가 쿠키/localStorage를 영속 보관.
    // gov.kr 세션이 살아있으면 성명 필드가 즉시 보임 → YESKEY 인증 전체 생략.
    const sessionAlive = await page.getByRole("textbox", { name: /성명/ })
      .first().waitFor({ state: "visible", timeout: 2_500 })
      .then(() => true).catch(() => false);

    if (sessionAlive) {
      step("gov.kr 세션 재사용 — 인증 생략");
      logger.info("gov.kr 기존 세션 유효 — YESKEY 인증 건너뜀");
    } else {
      // ── 2. 금융인증서 링크 클릭 → YESKEY iframe 진입 ───────────────
      step("금융인증서 인증");
      const preClickFrameUrls = await clickThroughYeskeyLinks(page);
      const frame = await getCertFrame(page, preClickFrameUrls);

      // ── 3. PIN 입력 ─────────────────────────────────────────────────
      step("PIN 입력 중");
      // Promise.any — 4가지 selector를 동시에 감시, 첫 번째 성공한 것으로 진행
      const fastSels = ["button", "td", "li", "[role='button']"];
      const keypadReady = await Promise.any(
        fastSels.map((sel) =>
          frame.locator(sel).filter({ hasText: /^[0-9]$/ }).first()
            .waitFor({ state: "visible", timeout: 10_000 }),
        ),
      ).then(() => true).catch(() => false);

      if (!keypadReady) {
        // 폴백: 구 컨테이너 셀렉터
        let found = false;
        for (const sel of KEYPAD_CONTAINER_SELECTORS) {
          try {
            await frame.locator(sel).first().waitFor({ state: "visible", timeout: 1_500 });
            found = true;
            break;
          } catch { /* 다음 */ }
        }
        if (!found) {
          if (process.env.FINAUTH_NETLOG === "1") {
            try {
              await page.screenshot({ path: "/tmp/finauth-fail.png", fullPage: true });
              const dump: Record<string, unknown> = {};
              const frames = page.frames().filter((f) => f.url().includes("yeskey"));
              dump["frames"] = [];
              for (const f of frames) {
                const info = await f.evaluate(() => ({
                  url: location.href,
                  bodyText: (document.body as HTMLElement)?.innerText?.slice(0, 800) ?? "",
                  buttons: Array.from(document.querySelectorAll("button, a, [role=button]"))
                    .map((b) => (b as HTMLElement).innerText?.trim())
                    .filter(Boolean).slice(0, 40),
                  inputs: Array.from(document.querySelectorAll("input:not([type=hidden])"))
                    .map((i) => (i as HTMLInputElement).type + ":" + ((i as HTMLInputElement).placeholder || (i as HTMLInputElement).name)),
                })).catch((e) => ({ err: String(e) }));
                (dump["frames"] as unknown[]).push(info);
              }
              const { writeFileSync } = await import("node:fs");
              writeFileSync("/tmp/finauth-fail.json", JSON.stringify(dump, null, 2));
              logger.info("실패 진단 저장: /tmp/finauth-fail.png, /tmp/finauth-fail.json");
            } catch (e) { logger.warn({ e: String(e) }, "진단 덤프 실패"); }
          }
          throw new IdCardError(
            "저장된 금융인증서가 없습니다. POST /v1/verify/id-card/setup/request 로 먼저 설정하세요.",
            "SETUP_REQUIRED",
          );
        }
      }

      await enterPinViaOcrKeypad(frame, pin, page);

      // 마지막 자리 입력 후 자동 제출인 경우도 있고, "확인" 버튼이 있는 경우도 있음
      try {
        const confirmBtn = frame.getByRole("button", { name: "확인" }).first();
        await confirmBtn.waitFor({ state: "visible", timeout: 3_000 });
        const cbox = await confirmBtn.boundingBox();
        if (cbox) {
          await page.mouse.click(cbox.x + cbox.width / 2, cbox.y + cbox.height / 2);
        } else {
          await confirmBtn.click({ timeout: 3_000 });
        }
        logger.info("PIN 확인 버튼 클릭 완료");
      } catch {
        logger.info("확인 버튼 없음 — 6자리 자동 제출로 간주");
      }

      // 고정 sleep(2000ms) 대신 성명 필드 출현을 event-driven으로 대기
      step("인증 완료 대기");
      await page.getByRole("textbox", { name: /성명/ }).first()
        .waitFor({ state: "visible", timeout: 20_000 });
    }

    // ── 4. 성명 입력 ──────────────────────────────────────────────────
    step("성명 입력");
    const nameBox = page.getByRole("textbox", { name: /성명/ }).first();
    await nameBox.waitFor({ state: "visible", timeout: DOM_TIMEOUT });
    await nameBox.fill(name);
    await nameBox.press("Tab");

    // ── 5. 주민등록번호 입력 ──────────────────────────────────────────
    step("주민등록번호 입력");
    const rrnFrontBox = page.getByRole("textbox", { name: /주민\s*등록번호\s*앞/ }).first();
    await rrnFrontBox.waitFor({ state: "visible", timeout: DOM_TIMEOUT });
    await rrnFrontBox.fill(rrnFront);
    await rrnFrontBox.press("Tab");

    const rrnBackBox = page.getByRole("textbox", { name: /주민\s*등록번호\s*뒷/ }).first();
    await rrnBackBox.waitFor({ state: "visible", timeout: DOM_TIMEOUT });
    await rrnBackBox.fill(rrnBack);
    await rrnBackBox.press("Tab");

    // ── 6. 발급일자 입력 ──────────────────────────────────────────────
    step("발급일자 입력");
    const issueDateBox = page.getByRole("textbox", { name: /발급일자/ }).first();
    await issueDateBox.waitFor({ state: "visible", timeout: DOM_TIMEOUT });
    await issueDateBox.fill(issueDate);

    // ── 7. 캡차 해결 루프 ─────────────────────────────────────────────
    let captchaSolver: CaptchaSolver = "groq";
    let solverFailCount = 0; // 같은 솔버 연속 실패 횟수 (2회 초과 시 솔버 전환)

    /** 캡차 이미지 새로고침 — "새로고침" 또는 "다시" 버튼 */
    const refreshCaptcha = async (): Promise<void> => {
      try {
        const refreshBtn = page.locator(
          "button:has-text('새로고침'), button:has-text('새로 받기'), " +
          "a:has-text('새로고침'), img[alt*='새로고침'], img[alt*='refresh'], " +
          "[onclick*='captcha'], [class*='captcha'][class*='refresh']",
        ).first();
        await refreshBtn.waitFor({ state: "visible", timeout: 1_500 });
        await refreshBtn.click();
        await page.waitForTimeout(600);
        logger.info("캡차 새로고침 완료");
      } catch { /* 버튼 없으면 무시 */ }
    };

    for (let attempt = 1; attempt <= MAX_CAPTCHA_TRIES; attempt++) {
      step(`캡차 해결 중 (시도 ${attempt}/${MAX_CAPTCHA_TRIES}, solver: ${captchaSolver})`);

      const captchaImg = await screenshotCaptcha(page);
      let captchaText = "";
      try {
        const raw = await solveCaptcha(captchaImg, captchaSolver);
        // 응답 정제: 공백·특수문자 제거, 영숫자만 남김
        captchaText = raw.replace(/[^a-zA-Z0-9가-힣]/g, "").trim();
      } catch (e) {
        logger.warn({ err: String(e) }, "캡차 솔버 예외, 솔버 전환");
        captchaSolver = nextSolver(captchaSolver);
        solverFailCount = 0;
        continue;
      }

      if (!captchaText || captchaText.length < 4) {
        logger.warn({ captchaText }, "캡차 응답이 너무 짧음");
        solverFailCount++;
        if (solverFailCount >= 2) { captchaSolver = nextSolver(captchaSolver); solverFailCount = 0; }
        await refreshCaptcha();
        continue;
      }

      logger.info({ attempt, captchaText, captchaSolver }, "캡차 해결 시도");

      const captchaInput = page.getByRole("textbox", { name: /입력확인/ }).first();
      await captchaInput.waitFor({ state: "visible", timeout: DOM_TIMEOUT });
      await captchaInput.fill("");
      await captchaInput.fill(captchaText);

      step("확인하기 클릭");
      await page.getByRole("button", { name: "확인하기" }).click();
      await page.waitForFunction(
        () => {
          const t = (document.body as HTMLElement).innerText;
          return t.includes("일치합니다") || t.includes("일치하지 않습니다") ||
                 t.includes("보안문자") || t.includes("입력확인") || t.includes("다시 입력");
        },
        { timeout: 10_000 },
      ).catch(() => { /* 타임아웃 시 bodyText 체크로 진행 */ });

      const bodyText = await page.evaluate("document.body.innerText").catch(() => "") as string;

      if (bodyText.includes("등록된 내용과 일치") || bodyText.includes("일치하지 않습니다")) {
        return parseResult(page);
      }
      if (bodyText.includes("보안문자") || bodyText.includes("입력확인") || bodyText.includes("다시 입력")) {
        logger.warn({ attempt, captchaText }, "캡차 거부됨 — 새로고침 후 재시도");
        solverFailCount++;
        // 같은 솔버 2회 연속 실패 시 전환
        if (solverFailCount >= 2) { captchaSolver = nextSolver(captchaSolver); solverFailCount = 0; }
        await refreshCaptcha();
        await page.waitForTimeout(500);
        continue;
      }

      logger.warn({ bodyText: bodyText.slice(0, 300) }, "예상치 못한 페이지 상태");
      break;
    }

    throw new IdCardError("캡차 최대 시도 횟수 초과", "CAPTCHA_FAILED");
  } finally {
    if (process.env.FINAUTH_NETLOG === "1") {
      try {
        const { writeFileSync } = await import("node:fs");
        writeFileSync("/tmp/finauth-netlog.json", JSON.stringify(netEntries, null, 2));
        logger.info({ count: netEntries.length }, "네트워크 로그 저장: /tmp/finauth-netlog.json");
      } catch { /* ignore */ }
    }
    if (sessionId) stopCapture(sessionId, "완료");
    await page.close().catch(() => {});
    await ctx.close().catch(() => {});
  }
}

// ============================================================
// ── 인증 방식 preference (runtime 전환) ─────────────────────
// ============================================================

type IdCardMethodPref = "shared-cert" | "financial-cert" | "auto";
let _preferredMethod: IdCardMethodPref = "auto";

export function setIdCardMethodPref(m: IdCardMethodPref): void {
  _preferredMethod = m;
  logger.info({ method: m }, "주민등록증 인증 방식 전환");
}

export function getIdCardMethodPref(): IdCardMethodPref {
  return _preferredMethod;
}

/** 실제로 사용할 방식 결정 (auto → env 기반 자동 선택) */
export function getEffectiveIdCardMethod(): "shared-cert" | "financial-cert" {
  if (_preferredMethod === "shared-cert") return "shared-cert";
  if (_preferredMethod === "financial-cert") return "financial-cert";
  return process.env.CERT_P12_B64 ? "shared-cert" : "financial-cert";
}

/** 공동인증서 비밀번호 환경변수 읽기 (CERT_PASS → CERT_P12_PASSWORD 우선순위) */
function getCertPass(): string | undefined {
  return process.env.CERT_PASS ?? process.env.CERT_P12_PASSWORD;
}

/** 공동인증서 사용 가능 여부 (CERT_P12_B64 + 비밀번호 설정 여부) */
export function isSharedCertAvailable(): boolean {
  return !!process.env.CERT_P12_B64 && !!getCertPass();
}

// ============================================================
// ── 공동인증서 XKP 비밀번호 키패드 입력 ─────────────────────
// ============================================================

/**
 * XKP 이미지 키패드 좌표 클릭 대신, 비밀번호 입력창에 직접 텍스트 입력을
 * 시도한다. XKP는 보통 보안상 readonly 처리된 필드라 직접 입력이 막혀 있는
 * 경우가 많지만, 사이트/세션에 따라 허용되는 경우도 있어 우선 시도해볼
 * 가치가 있다 — 성공하면 매번 랜덤 배치되는 키패드를 OCR로 읽어 좌표를
 * 클릭하는 불안정한 경로를 완전히 생략할 수 있다.
 *
 * 1) fill() 시도 — 가장 빠르지만 필드가 readonly/disabled면 즉시 예외 발생.
 * 2) 실패 시 pressSequentially()로 실제 keydown/keyup 이벤트 시퀀스를 보내
 *    본다 — 일부 구현은 readonly는 아니고 이미지 키패드만 위에 겹쳐 보여줄
 *    뿐이라 실제 키 입력이 그대로 반영되는 경우가 있다.
 * 두 방법 모두 입력 후 inputValue() 길이로 실제 반영 여부를 검증하고,
 * 검증에 실패하면 필드를 비운 뒤 false를 반환해 호출부가 기존 OCR+클릭
 * 방식으로 폴백하도록 한다.
 */
async function tryDirectPasswordEntry(
  page: Page,
  pwdInput: Locator,
  password: string,
): Promise<boolean> {
  const verifyValue = async (): Promise<boolean> => {
    await page.waitForTimeout(250);
    const value = await pwdInput.inputValue().catch(() => "");
    return value.length === password.length;
  };

  // 1) fill()
  try {
    await pwdInput.fill(password, { timeout: 3_000 });
    if (await verifyValue()) {
      logger.info("인증서 비밀번호: 텍스트 입력창 직접 입력(fill) 성공 — 키패드 클릭 생략");
      return true;
    }
    logger.info("인증서 비밀번호: fill() 후 값 불일치 — pressSequentially 시도");
  } catch (e) {
    logger.info({ err: String(e) }, "인증서 비밀번호: fill() 실패(필드가 readonly일 가능성) — pressSequentially 시도");
  }
  await pwdInput.fill("").catch(() => {});

  // 2) 실제 키 입력 이벤트 시퀀스
  try {
    await pwdInput.click({ timeout: 2_000 });
    await pwdInput.pressSequentially(password, { delay: 60, timeout: 5_000 });
    if (await verifyValue()) {
      logger.info("인증서 비밀번호: 텍스트 입력창 직접 입력(pressSequentially) 성공 — 키패드 클릭 생략");
      return true;
    }
    logger.info("인증서 비밀번호: pressSequentially() 후에도 값 불일치 — XKP 키패드 클릭으로 폴백");
  } catch (e) {
    logger.info({ err: String(e) }, "인증서 비밀번호: pressSequentially() 실패 — XKP 키패드 클릭으로 폴백");
  }
  await pwdInput.fill("").catch(() => {});
  return false;
}

/**
 * 공동인증서 비밀번호 XKP 키패드 입력.
 * XKP = INISOFT 가상 키보드. `.xkp_sp.xkpNN > img` 스프라이트 방식으로
 * 매 세션마다 숫자 배치가 랜덤으로 변경된다 → OCR로 위치 파악 후 클릭.
 */
async function enterPasswordViaXkpKeypad(page: Page, password: string): Promise<void> {
  // XKP 키패드가 나타날 때까지 대기
  await page.locator(".xkp_sp").first().waitFor({ state: "visible", timeout: 10_000 });
  await page.waitForTimeout(400); // 스프라이트 렌더 안정 대기

  /** 전체 .xkp_sp 요소의 합산 bounding box 계산 */
  const getKeypadBox = async (): Promise<{ x: number; y: number; width: number; height: number } | null> =>
    page.evaluate(() => {
      const els = Array.from(document.querySelectorAll(".xkp_sp"));
      if (els.length === 0) return null;
      let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
      for (const el of els) {
        const r = el.getBoundingClientRect();
        if (r.width === 0 || r.height === 0) continue;
        minX = Math.min(minX, r.left);   minY = Math.min(minY, r.top);
        maxX = Math.max(maxX, r.right);  maxY = Math.max(maxY, r.bottom);
      }
      return minX === Infinity ? null : { x: minX, y: minY, width: maxX - minX, height: maxY - minY };
    });

  const kBox = await getKeypadBox();
  if (!kBox) throw new IdCardError("XKP 키패드 bounding box를 찾을 수 없습니다", "PIN_ENTRY_FAILED");

  /** 키패드 스크린샷 → OCR position map (% of screenshot) */
  const takeAndOcr = async (): Promise<Map<string, DigitPosition>> => {
    const pad = 8;
    const buf = await page.screenshot({
      clip: {
        x:      Math.max(0, kBox.x - pad),
        y:      Math.max(0, kBox.y - pad),
        width:  kBox.width + pad * 2,
        height: kBox.height + pad * 2,
      },
    });
    return getKeypadPositionMap(buf);
  };

  let posMap = await takeAndOcr();

  let charIdx = 0;
  for (const digit of password) {
    let pos = posMap.get(digit);
    if (!pos) {
      // 재셔플 또는 OCR 실패 → 재시도 1회
      logger.warn({ charIdx }, "XKP: 자리 미발견 — OCR 재시도");
      posMap = await takeAndOcr();
      pos = posMap.get(digit);
      if (!pos) throw new IdCardError(`XKP 키패드에서 위치 미발견 (idx=${charIdx})`, "PIN_ENTRY_FAILED");
    }

    // % 좌표 → 페이지 절대 좌표
    const pad = 8;
    const clipX = Math.max(0, kBox.x - pad);
    const clipY = Math.max(0, kBox.y - pad);
    const clipW = kBox.width + pad * 2;
    const clipH = kBox.height + pad * 2;
    const px = clipX + (pos.cx / 100) * clipW;
    const py = clipY + (pos.cy / 100) * clipH;

    await page.mouse.click(px, py);
    logger.info({ idx: charIdx, px: Math.round(px), py: Math.round(py) }, "XKP 키패드 클릭");
    await page.waitForTimeout(130);
    charIdx++;
  }

  // XKP "확인(OK)" 버튼 — 없으면 스킵 (자동 제출 또는 별도 확인 버튼으로 진행)
  try {
    // XKP OK 버튼은 보통 특정 xkpNNN 클래스이며 텍스트가 없음.
    // 페이지 레벨의 visible "확인" role button을 시도.
    const okBtn = page.getByRole("button", { name: /^확인$/ }).last();
    await okBtn.waitFor({ state: "visible", timeout: 1_500 });
    await okBtn.click();
    logger.info("XKP OK 버튼 클릭");
  } catch { /* XKP가 자동 제출하거나 별도 확인 버튼이 없는 경우 */ }
}

// ============================================================
// ── 공동인증서(.p12) 기반 주민등록증 진위확인 ───────────────
// ============================================================

/**
 * 공동인증서(.p12 파일) 방식 주민등록증 진위확인.
 *
 * 환경변수:
 *   CERT_P12_B64  : base64 인코딩된 .p12 파일
 *   CERT_PASS     : 인증서 비밀번호
 *
 * setup 단계 없음 — 매 호출마다 임시 파일로 로드 후 삭제.
 */
export async function verifyIdCardWithSharedCert(
  params: IdCardParams,
  onStep?: (step: string) => void,
  sessionId?: string,
): Promise<IdCardResult> {
  const { name, rrnFront, rrnBack, issueDate } = params;

  const certB64 = process.env.CERT_P12_B64;
  const certPass = getCertPass();
  if (!certB64) throw new IdCardError("CERT_P12_B64 환경변수 미설정", "FAILED");
  if (!certPass) throw new IdCardError("CERT_PASS (또는 CERT_P12_PASSWORD) 환경변수 미설정", "FAILED");

  const step = (s: string) => { logger.info({ step: s }, "SharedCert step"); onStep?.(s); };

  // 임시 .p12 파일 저장
  const tmpP12Path = `/tmp/cert-${Date.now()}.p12`;
  const { writeFileSync: fsWrite } = await import("node:fs");
  fsWrite(tmpP12Path, Buffer.from(certB64, "base64"));
  logger.info({ tmpP12Path }, "공동인증서 임시 파일 저장");

  step("브라우저 시작 중");
  const { page, context: ctx } = await browserPool.newPage();
  if (sessionId) startCapture(sessionId, page);

  try {
    // ── 1. gov.kr 접속 ────────────────────────────────────────────────────
    step("gov.kr 접속 중");
    await page.goto(GOVKR_URL, { waitUntil: "domcontentloaded", timeout: NAV_TIMEOUT });

    // ── 2. "인증서 인증하고 진위 확인하기" 클릭 ──────────────────────────
    step("공동인증서 진위확인 진입");
    const certBtn = page.getByRole("button", { name: "인증서 인증하고 진위 확인하기" });
    await certBtn.waitFor({ state: "visible", timeout: 10_000 });
    await certBtn.click();

    // ── 3. "공동인증서" 탭 링크 클릭 ─────────────────────────────────────
    const sharedLink = page.getByRole("link", { name: "공동인증서" });
    await sharedLink.waitFor({ state: "visible", timeout: 8_000 });
    await sharedLink.click();
    await page.waitForTimeout(600);

    // ── 4. "인증서찾기" 라디오 클릭 ──────────────────────────────────────
    const findRadio = page.getByRole("radio", { name: "인증서찾기" });
    await findRadio.waitFor({ state: "visible", timeout: 8_000 });
    await findRadio.click();
    await page.waitForTimeout(400);

    // ── 5. 인증서 파일 업로드 ─────────────────────────────────────────────
    step("인증서 파일 업로드");
    let fileUploaded = false;

    // 방법 A: "인증서 열기" 텍스트 요소에 직접 setInputFiles (Playwright 녹화 기준)
    try {
      const opener = page.getByText("인증서 열기").first();
      await opener.waitFor({ state: "attached", timeout: 5_000 });
      await opener.setInputFiles(tmpP12Path);
      fileUploaded = true;
      logger.info("인증서 파일 업로드 (직접 setInputFiles on '인증서 열기')");
    } catch { /* 다음 방법 */ }

    // 방법 B: input[type="file"] 직접 접근
    if (!fileUploaded) {
      try {
        const fileInput = page.locator('input[type="file"]').first();
        await fileInput.waitFor({ state: "attached", timeout: 4_000 });
        await fileInput.setInputFiles(tmpP12Path);
        fileUploaded = true;
        logger.info("인증서 파일 업로드 (input[type=file])");
      } catch { /* 다음 방법 */ }
    }

    // 방법 C: filechooser 이벤트 대기 + "인증서 열기" 클릭
    if (!fileUploaded) {
      try {
        const [fileChooser] = await Promise.all([
          page.waitForEvent("filechooser", { timeout: 8_000 }),
          page.getByText("인증서 열기").first().click().catch(() =>
            page.locator("button:has-text('열기'), button:has-text('찾기')").first().click()
          ),
        ]);
        await fileChooser.setFiles(tmpP12Path);
        fileUploaded = true;
        logger.info("인증서 파일 업로드 (filechooser 이벤트)");
      } catch { /* 실패 */ }
    }

    if (!fileUploaded) {
      throw new IdCardError("인증서 파일 업로드에 실패했습니다", "PAGE_ERROR");
    }
    await page.waitForTimeout(800);

    // ── 6. 비밀번호 입력 — 텍스트 직접 입력 우선, 실패 시 XKP 가상 키패드 ──
    step("인증서 비밀번호 입력");
    const pwdInput = page.getByRole("textbox", { name: /인증서\s*암호/ }).first();
    await pwdInput.waitFor({ state: "visible", timeout: 10_000 });

    // 이미지 키패드 좌표 클릭(OCR)은 매번 랜덤 배치를 읽어야 해 불안정하므로,
    // 먼저 입력창에 직접 텍스트 입력이 통하는지 시도해보고 실패할 때만
    // 기존 XKP 키패드 클릭 방식으로 폴백한다.
    const directOk = await tryDirectPasswordEntry(page, pwdInput, certPass);
    if (!directOk) {
      // 비밀번호 입력창 클릭 → XKP 팝업 활성화
      await pwdInput.click();
      await page.waitForTimeout(500);
      await enterPasswordViaXkpKeypad(page, certPass);
    }
    await page.waitForTimeout(600);

    // ── 7. 인증서 확인 버튼 (XKP OK 이후 별도 "확인" 버튼이 있을 수 있음) ─
    try {
      const loginBtn = page.getByRole("button", { name: /^(확인|로그인|인증)$/ }).first();
      await loginBtn.waitFor({ state: "visible", timeout: 3_000 });
      await loginBtn.click();
      logger.info("인증서 확인/로그인 버튼 클릭");
    } catch { /* 없으면 skip */ }

    // ── 8. 성명 필드 대기 (인증 완료 → 진위확인 폼) ─────────────────────
    step("인증 완료 대기");
    await page.getByRole("textbox", { name: /성명/ }).first()
      .waitFor({ state: "visible", timeout: 30_000 });

    // ── 9. 성명 입력 ───────────────────────────────────────────────────────
    step("성명 입력");
    const nameBox = page.getByRole("textbox", { name: /성명/ }).first();
    await nameBox.fill(name);
    await nameBox.press("Tab");

    // ── 10. 주민등록번호 입력 ──────────────────────────────────────────────
    step("주민등록번호 입력");
    const rrnFrontBox = page.getByRole("textbox", { name: /주민\s*등록번호\s*앞/ }).first();
    await rrnFrontBox.waitFor({ state: "visible", timeout: DOM_TIMEOUT });
    await rrnFrontBox.fill(rrnFront);
    await rrnFrontBox.press("Tab");

    const rrnBackBox = page.getByRole("textbox", { name: /주민\s*등록번호\s*뒷/ }).first();
    await rrnBackBox.waitFor({ state: "visible", timeout: DOM_TIMEOUT });
    await rrnBackBox.fill(rrnBack);
    await rrnBackBox.press("Tab");

    // ── 11. 발급일자 입력 ──────────────────────────────────────────────────
    step("발급일자 입력");
    const issueDateBox = page.getByRole("textbox", { name: /발급일자/ }).first();
    await issueDateBox.waitFor({ state: "visible", timeout: DOM_TIMEOUT });
    await issueDateBox.fill(issueDate);

    // ── 12. 캡차 해결 루프 ─────────────────────────────────────────────────
    let captchaSolver: CaptchaSolver = "groq";
    let solverFailCount = 0;

    const refreshCaptcha = async (): Promise<void> => {
      try {
        const btn = page.locator(
          "button:has-text('새로고침'), button:has-text('새로 받기'), " +
          "a:has-text('새로고침'), img[alt*='새로고침'], img[alt*='refresh']",
        ).first();
        await btn.waitFor({ state: "visible", timeout: 1_500 });
        await btn.click();
        await page.waitForTimeout(600);
      } catch { /* ignore */ }
    };

    for (let attempt = 1; attempt <= MAX_CAPTCHA_TRIES; attempt++) {
      step(`캡차 해결 중 (시도 ${attempt}/${MAX_CAPTCHA_TRIES}, solver: ${captchaSolver})`);

      const captchaImg = await screenshotCaptcha(page);
      let captchaText = "";
      try {
        const raw = await solveCaptcha(captchaImg, captchaSolver);
        captchaText = raw.replace(/[^a-zA-Z0-9가-힣]/g, "").trim();
      } catch {
        captchaSolver = nextSolver(captchaSolver);
        solverFailCount = 0;
        continue;
      }

      if (!captchaText || captchaText.length < 4) {
        solverFailCount++;
        if (solverFailCount >= 2) { captchaSolver = nextSolver(captchaSolver); solverFailCount = 0; }
        await refreshCaptcha();
        continue;
      }

      logger.info({ attempt, captchaText, captchaSolver }, "공동인증서 캡차 해결 시도");

      const captchaInput = page.getByRole("textbox", { name: /입력확인/ }).first();
      await captchaInput.fill("");
      await captchaInput.fill(captchaText);

      step("확인하기 클릭");
      await page.getByRole("button", { name: "확인하기" }).click();
      await page.waitForFunction(
        () => {
          const t = (document.body as HTMLElement).innerText;
          return t.includes("일치합니다") || t.includes("일치하지 않습니다") ||
                 t.includes("보안문자") || t.includes("입력확인") || t.includes("다시 입력");
        },
        { timeout: 10_000 },
      ).catch(() => {});

      const bodyText = await page.evaluate("document.body.innerText").catch(() => "") as string;

      if (bodyText.includes("등록된 내용과 일치") || bodyText.includes("일치하지 않습니다")) {
        return parseResult(page);
      }
      if (bodyText.includes("보안문자") || bodyText.includes("입력확인") || bodyText.includes("다시 입력")) {
        solverFailCount++;
        if (solverFailCount >= 2) { captchaSolver = nextSolver(captchaSolver); solverFailCount = 0; }
        await refreshCaptcha();
        await page.waitForTimeout(500);
        continue;
      }

      logger.warn({ bodyText: bodyText.slice(0, 300) }, "예상치 못한 페이지 상태 (shared-cert)");
      break;
    }

    throw new IdCardError("캡차 최대 시도 횟수 초과 (shared-cert)", "CAPTCHA_FAILED");
  } finally {
    try { rmSync(tmpP12Path, { force: true }); } catch { /* ignore */ }
    if (sessionId) stopCapture(sessionId, "완료");
    await page.close().catch(() => {});
    await ctx.close().catch(() => {});
  }
}
