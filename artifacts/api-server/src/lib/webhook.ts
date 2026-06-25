import { logger } from "./logger";

/**
 * Fire-and-forget HTTPS POST to a merchant webhook URL.
 * Logs success/failure but never throws — callers should not await.
 */
export async function fireWebhook(webhookUrl: string, payload: object): Promise<void> {
  try {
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
