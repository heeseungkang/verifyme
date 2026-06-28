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

        // 앱을 아직 한 번도 열지 않은 경우 prefs가 비어 있을 수 있다.
        // 이 때도 기본 URL을 채워서 수신 로그는 항상 남기도록 한다.
        String webhookUrl = prefs.getString("webhook_url", "");
        if (webhookUrl.isEmpty()) {
            webhookUrl = "https://api.verify.me.kr/api/v1/sms/webhook";
            prefs.edit()
                .putString("webhook_url", webhookUrl)
                .putString("webhook_secret", "")
                .apply();
            Log.w(TAG, "Webhook URL was empty — seeded default");
        }
        String secret = prefs.getString("webhook_secret", "");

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

        // 최근 로그 저장 — webhook 전송 결과와 무관하게 수신 즉시 기록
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

        final SharedPreferences finalPrefs = prefs;
        executor.execute(() -> sendWebhook(finalPrefs, finalWebhookUrl, finalSecret, finalSender, finalBody, receivedAt));
    }

    /**
     * 전달 결과를 prefs에 기록한다. MainActivity가 이 값을 화면에 표시해
     * 전달 실패가 조용히 묻히지 않도록 한다.
     */
    private void recordDelivery(SharedPreferences prefs, String status) {
        String timestamp = new SimpleDateFormat("MM-dd HH:mm:ss", Locale.KOREA).format(new Date());
        prefs.edit().putString("last_delivery", "[" + timestamp + "] " + status).apply();
    }

    private void sendWebhook(SharedPreferences prefs, String webhookUrl, String secret, String sender, String body, long receivedAt) {
        if (secret == null || secret.isEmpty()) {
            recordDelivery(prefs, "\u26a0 전달 실패 — secret 미설정 (앱 설정에서 기기 secret을 입력하세요)");
            Log.w(TAG, "Webhook secret not configured — server will reject (401)");
        }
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
            if (responseCode >= 200 && responseCode < 300) {
                recordDelivery(prefs, "\u2713 전달 성공 (HTTP " + responseCode + ")");
            } else if (responseCode == 401) {
                recordDelivery(prefs, "\u2717 전달 거부 (HTTP 401) — secret이 서버와 불일치");
            } else {
                recordDelivery(prefs, "\u2717 전달 실패 (HTTP " + responseCode + ")");
            }
        } catch (Exception e) {
            Log.e(TAG, "Webhook failed: " + e.getMessage(), e);
            recordDelivery(prefs, "\u2717 전달 실패 — 서버 연결 불가: " + e.getMessage());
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
