import { useCallback } from "react";
import { useApp } from "@/context/AppContext";
import type { SmsLog } from "@/context/AppContext";

/**
 * HMAC-SHA256 서명 생성 (Web Crypto API 사용, Expo Go에서 동작)
 * 형식: "sha256=<hex>"
 */
async function createHmacSignature(secret: string, payload: string): Promise<string> {
  const encoder = new TextEncoder();
  const keyData = encoder.encode(secret);
  const msgData = encoder.encode(payload);

  const cryptoKey = await crypto.subtle.importKey(
    "raw",
    keyData,
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );

  const signature = await crypto.subtle.sign("HMAC", cryptoKey, msgData);
  const hexArray = Array.from(new Uint8Array(signature));
  const hex = hexArray.map((b) => b.toString(16).padStart(2, "0")).join("");
  return `sha256=${hex}`;
}

interface WebhookPayload {
  from: string;
  body: string;
  receivedAt: string;
}

export function useWebhook() {
  const { settings, updateLog } = useApp();

  const sendToWebhook = useCallback(
    async (log: SmsLog, payload: WebhookPayload) => {
      const { webhookUrl, webhookSecret } = settings;
      if (!webhookUrl) throw new Error("Webhook URL이 설정되지 않았습니다");

      const bodyStr = JSON.stringify(payload);
      const signature = webhookSecret
        ? await createHmacSignature(webhookSecret, bodyStr)
        : "sha256=unsigned";

      updateLog(log.id, { status: "pending" });

      const resp = await fetch(webhookUrl, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Webhook-Signature": signature,
        },
        body: bodyStr,
      });

      if (!resp.ok) {
        const text = await resp.text().catch(() => resp.statusText);
        throw new Error(`서버 응답 오류 (${resp.status}): ${text}`);
      }

      const data = (await resp.json()) as { matched: boolean; reason?: string; count?: number };
      if (data.matched) {
        updateLog(log.id, { status: "matched" });
      } else {
        updateLog(log.id, { status: "unmatched" });
      }
      return data;
    },
    [settings, updateLog],
  );

  return { sendToWebhook };
}
