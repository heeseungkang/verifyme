package kr.verifyme.smsreceiver;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.provider.Telephony;
import android.telephony.SmsMessage;
import android.util.Log;

import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.text.SimpleDateFormat;
import java.util.Date;
import java.util.Locale;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import javax.crypto.Mac;
import javax.crypto.spec.SecretKeySpec;

public class SmsBroadcastReceiver extends BroadcastReceiver {
    private static final String TAG = "SmsReceiver";
    private static final ExecutorService executor = Executors.newSingleThreadExecutor();

    @Override
    public void onReceive(Context context, Intent intent) {
        if (!Telephony.Sms.Intents.SMS_RECEIVED_ACTION.equals(intent.getAction())) return;

        SharedPreferences prefs = context.getSharedPreferences("sms_receiver_prefs", Context.MODE_PRIVATE);
        String webhookUrl = prefs.getString("webhook_url", "");
        String secret = prefs.getString("webhook_secret", "");

        if (webhookUrl.isEmpty()) {
            Log.w(TAG, "Webhook URL not configured — skipping");
            return;
        }

        SmsMessage[] messages = Telephony.Sms.Intents.getMessagesFromIntent(intent);
        if (messages == null || messages.length == 0) return;

        StringBuilder fullBody = new StringBuilder();
        String sender = null;
        for (SmsMessage msg : messages) {
            if (sender == null) sender = msg.getOriginatingAddress();
            fullBody.append(msg.getMessageBody());
        }

        final String finalSender = sender != null ? sender : "unknown";
        final String finalBody = fullBody.toString();
        final long receivedAt = System.currentTimeMillis();
        final String finalWebhookUrl = webhookUrl;
        final String finalSecret = secret;

        // 최근 로그 저장
        String timestamp = new SimpleDateFormat("MM-dd HH:mm:ss", Locale.KOREA).format(new Date(receivedAt));
        String logEntry = "[" + timestamp + "] " + finalSender + ": " + finalBody.substring(0, Math.min(finalBody.length(), 80));
        SharedPreferences.Editor editor = prefs.edit();
        String existing = prefs.getString("recent_log", "");
        String[] lines = existing.isEmpty() ? new String[0] : existing.split("\n");
        StringBuilder newLog = new StringBuilder(logEntry);
        int count = Math.min(lines.length, 9);
        for (int i = 0; i < count; i++) newLog.append("\n").append(lines[i]);
        editor.putString("recent_log", newLog.toString());
        editor.apply();

        executor.execute(() -> sendWebhook(finalWebhookUrl, finalSecret, finalSender, finalBody, receivedAt));
    }

    private void sendWebhook(String webhookUrl, String secret, String sender, String body, long receivedAt) {
        try {
            String payload = buildPayload(sender, body, receivedAt);
            String signature = hmacSha256(secret, payload);

            URL url = new URL(webhookUrl);
            HttpURLConnection conn = (HttpURLConnection) url.openConnection();
            conn.setRequestMethod("POST");
            conn.setRequestProperty("Content-Type", "application/json; charset=utf-8");
            conn.setRequestProperty("X-Signature", "sha256=" + signature);
            conn.setRequestProperty("User-Agent", "VerifyMe-SmsReceiver/1.0");
            conn.setConnectTimeout(10000);
            conn.setReadTimeout(10000);
            conn.setDoOutput(true);

            byte[] payloadBytes = payload.getBytes(StandardCharsets.UTF_8);
            conn.setFixedLengthStreamingMode(payloadBytes.length);
            try (OutputStream os = conn.getOutputStream()) {
                os.write(payloadBytes);
            }

            int responseCode = conn.getResponseCode();
            Log.i(TAG, "Webhook sent to " + webhookUrl + " → HTTP " + responseCode);
            conn.disconnect();
        } catch (Exception e) {
            Log.e(TAG, "Webhook failed: " + e.getMessage(), e);
        }
    }

    private String buildPayload(String sender, String body, long receivedAt) {
        return "{\"from\":\"" + escapeJson(sender) + "\","
             + "\"body\":\"" + escapeJson(body) + "\","
             + "\"receivedAt\":" + receivedAt + "}";
    }

    private String escapeJson(String s) {
        if (s == null) return "";
        return s.replace("\\", "\\\\")
                .replace("\"", "\\\"")
                .replace("\n", "\\n")
                .replace("\r", "\\r")
                .replace("\t", "\\t");
    }

    private String hmacSha256(String secret, String data) throws Exception {
        if (secret == null || secret.isEmpty()) return "no-secret";
        Mac mac = Mac.getInstance("HmacSHA256");
        mac.init(new SecretKeySpec(secret.getBytes(StandardCharsets.UTF_8), "HmacSHA256"));
        byte[] bytes = mac.doFinal(data.getBytes(StandardCharsets.UTF_8));
        StringBuilder sb = new StringBuilder();
        for (byte b : bytes) sb.append(String.format("%02x", b));
        return sb.toString();
    }
}
