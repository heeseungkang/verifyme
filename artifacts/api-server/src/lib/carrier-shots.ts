/**
 * In-memory live screenshot store for carrier verification automation.
 *
 * The dashboard test panel can poll the latest captured frame to watch the
 * Playwright automation progress in real time. Frames are periodically
 * captured from the live page while a session is active and discarded shortly
 * after it finishes. Nothing is persisted to disk.
 *
 * Frames contain user-entered PII (name/phone) rendered on the carrier page,
 * so the screenshot endpoint MUST enforce the same ownership checks as the
 * status endpoint.
 */

import type { Page } from "playwright";
import { logger } from "./logger";

interface ShotEntry {
  /** data:image/jpeg;base64,... or null until the first frame is captured */
  dataUrl: string | null;
  /** Human-readable progress label (Korean) */
  step: string;
  /** Epoch ms of the last update */
  updatedAt: number;
  /** True once the automation has finished (success or failure) */
  done: boolean;
}

const CAPTURE_INTERVAL_MS = 1_000;
const RETAIN_AFTER_DONE_MS = 60_000;

const store = new Map<string, ShotEntry>();
const intervals = new Map<string, ReturnType<typeof setInterval>>();
const pages = new Map<string, Page>();
const cleanupTimers = new Map<string, ReturnType<typeof setTimeout>>();

function ensureEntry(sessionId: string): ShotEntry {
  let entry = store.get(sessionId);
  if (!entry) {
    entry = { dataUrl: null, step: "준비 중", updatedAt: Date.now(), done: false };
    store.set(sessionId, entry);
  }
  return entry;
}

/**
 * Begin capturing frames for a session from the given page. Safe to call
 * repeatedly (e.g. when a fallback automation opens a fresh page) — the page
 * reference is swapped and a single interval is kept.
 */
export function startCapture(sessionId: string, page: Page): void {
  pages.set(sessionId, page);
  ensureEntry(sessionId);

  // Cancel a pending cleanup if the session was re-activated.
  const pendingCleanup = cleanupTimers.get(sessionId);
  if (pendingCleanup) {
    clearTimeout(pendingCleanup);
    cleanupTimers.delete(sessionId);
  }

  if (intervals.has(sessionId)) return;

  const tick = async (): Promise<void> => {
    const p = pages.get(sessionId);
    if (!p || p.isClosed()) return;
    try {
      const buf = await p.screenshot({ type: "jpeg", quality: 50, fullPage: false });
      const entry = store.get(sessionId);
      if (entry) {
        entry.dataUrl = `data:image/jpeg;base64,${buf.toString("base64")}`;
        entry.updatedAt = Date.now();
      }
    } catch {
      // Page may be mid-navigation or closing — keep the last good frame.
    }
  };

  void tick();
  const handle = setInterval(() => void tick(), CAPTURE_INTERVAL_MS);
  intervals.set(sessionId, handle);
}

/** Update the progress label shown alongside the live frame. */
export function setStep(sessionId: string, step: string): void {
  const entry = ensureEntry(sessionId);
  entry.step = step;
  entry.updatedAt = Date.now();
}

/**
 * Stop capturing for a session and mark it done. Idempotent. The last frame is
 * retained briefly so the UI can show the final state before it disappears.
 */
export function stopCapture(sessionId: string, finalStep?: string): void {
  const handle = intervals.get(sessionId);
  if (handle) {
    clearInterval(handle);
    intervals.delete(sessionId);
  }
  pages.delete(sessionId);

  // When a final step is provided, ensure a done entry exists even if capture
  // never started (e.g. automation failed before the first page opened) so the
  // frontend poller can observe `done` and stop polling instead of looping.
  const entry = finalStep ? ensureEntry(sessionId) : store.get(sessionId);
  if (entry) {
    entry.done = true;
    if (finalStep) entry.step = finalStep;
    entry.updatedAt = Date.now();

    if (!cleanupTimers.has(sessionId)) {
      const timer = setTimeout(() => {
        store.delete(sessionId);
        cleanupTimers.delete(sessionId);
      }, RETAIN_AFTER_DONE_MS);
      cleanupTimers.set(sessionId, timer);
    }
  }

  logger.debug({ sessionId }, "Carrier screenshot capture stopped");
}

/** Latest frame + progress for a session, or undefined if unknown/expired. */
export function getLatestShot(sessionId: string): ShotEntry | undefined {
  return store.get(sessionId);
}
