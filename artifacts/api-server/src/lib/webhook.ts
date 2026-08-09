import { logger } from "./logger";
import { isSafeWebhookUrl } from "./ssrf";

/**
 * Fire-and-forget HTTPS POST to a merchant webhook URL.
 * Logs success/failure but never throws — callers should not await.
 *
 * Security: the target URL must not point at internal/loopback/metadata
 * addresses (SSRF). If validation fails we drop the request and log a warning
 * instead of ever probing internal services.
 */
export async function fireWebhook(webhookUrl: string, payload: object): Promise<void> {
  try {
    if (!(await isSafeWebhookUrl(webhookUrl))) {
      logger.warn({ webhookUrl }, "Webhook blocked — target resolves to an internal/blocked address (SSRF guard)");
      return;
    }
    const res = await fetch(webhookUrl, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "User-Agent": "Verifyme/1.0",
      },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(10_000),
    });
    logger.info({ webhookUrl, status: res.status }, "Webhook delivered");
  } catch (err) {
    logger.warn({ webhookUrl, err }, "Webhook delivery failed");
  }
}
