package kr.verifyme.smsreceiver;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.os.PowerManager;
import android.provider.Telephony;
import android.telephony.SmsMessage;
import android.util.Log;

import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.text.SimpleDateFormat;
import java.util.Date;
import java.util.Locale;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import javax.crypto.Mac;
import javax.crypto.spec.SecretKeySpec;

public class SmsBroadcastReceiver extends BroadcastReceiver {
    private static final String TAG    = "SmsReceiver";
    private static final String PREFS  = "sms_receiver_prefs";
    private static final ExecutorService executor = Executors.newSingleThreadExecutor();

    // 기본 webhook URL — build-apk.sh 실행 시 WEBHOOK_BASE_URL 환경변수로 교체됩니다.
    // Remix 후 build-apk.sh를 통해 빌드하면 이 값이 자동으로 치환됩니다.
    private static final String DEFAULT_WEBHOOK_BASE_URL = "https://api.verify.me.kr";

    @Override
    public void onReceive(Context context, Intent intent) {
        final String action = intent.getAction();

        // ① 부팅 완료 → ContentObserver 서비스 재시작
        if (Intent.ACTION_BOOT_COMPLETED.equals(action)) {
            Log.i(TAG, "BOOT_COMPLETED — starting SmsObserverService");
            Intent svc = new Intent(context, SmsObserverService.class);
            try { context.startForegroundService(svc); } catch (Exception e) { Log.e(TAG, "startForegroundService failed: " + e.getMessage()); }
            return;
        }

        // ② 일반 SMS 수신 (RCS는 여기서 오지 않음 — SmsObserverService가 담당)
        if (!Telephony.Sms.Intents.SMS_RECEIVED_ACTION.equals(action)) return;

        SharedPreferences prefs = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE);

        String webhookUrl = prefs.getString("webhook_url", "");
        if (webhookUrl.isEmpty()) {
            webhookUrl = DEFAULT_WEBHOOK_BASE_URL + "/api/v1/sms/webhook";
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

        final String finalSender     = sender != null ? sender : "unknown";
        final String finalBody       = fullBody.toString();
        final long   receivedAt      = System.currentTimeMillis();
        final String finalWebhookUrl = webhookUrl;
        final String finalSecret     = secret;
        final SharedPreferences finalPrefs = prefs;

        // 수신 즉시 로그 저장 (전송 결과와 무관)
        SmsObserverService.saveLog(prefs, "[SMS]", finalSender, finalBody, receivedAt);

        // 화면이 꺼진(Doze) 상태에서 네트워크 콜이 완료되기 전에 장치가 다시 잠들지
        // 않도록 partial WakeLock을 잡고 executor 내부에서 해제한다.
        PowerManager pm = (PowerManager) context.getSystemService(Context.POWER_SERVICE);
        if (pm == null) return;
        final PowerManager.WakeLock wl = pm.newWakeLock(
            PowerManager.PARTIAL_WAKE_LOCK, "smsreceiver:smsbcast");
        wl.acquire(60_000L); // 최대 60초 (네트워크 타임아웃 10s보다 충분히 길게)

        executor.execute(() -> {
            try {
                sendWebhook(finalPrefs, finalWebhookUrl, finalSecret, finalSender, finalBody, receivedAt);
            } finally {
                if (wl.isHeld()) wl.release();
            }
        });
    }

    private void recordDelivery(SharedPreferences prefs, String status) {
        String ts = new SimpleDateFormat("MM-dd HH:mm:ss", Locale.KOREA).format(new Date());
        prefs.edit().putString("last_delivery", "[" + ts + "] " + status).apply();
    }

    private void sendWebhook(SharedPreferences prefs, String webhookUrl, String secret,
                              String sender, String body, long receivedAt) {
        if (secret == null || secret.isEmpty()) {
            recordDelivery(prefs, "⚠ 전달 실패 — secret 미설정 (앱 설정에서 기기 secret을 입력하세요)");
            Log.w(TAG, "Webhook secret not configured — server will reject (401)");
        }
        try {
            String payload   = buildPayload(sender, body, receivedAt);
            String signature = hmacSha256(secret, payload);

            URL url = new URL(webhookUrl);
            HttpURLConnection conn = (HttpURLConnection) url.openConnection();
            conn.setRequestMethod("POST");
            conn.setRequestProperty("Content-Type", "application/json; charset=utf-8");
            conn.setRequestProperty("X-Signature", "sha256=" + signature);
            conn.setRequestProperty("User-Agent", "VerifyMe-SmsReceiver/1.5");
            conn.setConnectTimeout(10000);
            conn.setReadTimeout(10000);
            conn.setDoOutput(true);
            byte[] bytes = payload.getBytes(StandardCharsets.UTF_8);
            conn.setFixedLengthStreamingMode(bytes.length);
            try (OutputStream os = conn.getOutputStream()) { os.write(bytes); }
            int code = conn.getResponseCode();
            conn.disconnect();

            if (code >= 200 && code < 300) {
                recordDelivery(prefs, "✓ 전달 성공 (HTTP " + code + ")");
            } else if (code == 401) {
                recordDelivery(prefs, "✗ 전달 거부 (HTTP 401) — secret이 서버와 불일치");
            } else {
                recordDelivery(prefs, "✗ 전달 실패 (HTTP " + code + ")");
            }
            Log.i(TAG, "Webhook → HTTP " + code);
        } catch (Exception e) {
            Log.e(TAG, "Webhook failed: " + e.getMessage(), e);
            recordDelivery(prefs, "✗ 전달 실패 — 서버 연결 불가: " + e.getMessage());
        }
    }

    private String buildPayload(String sender, String body, long receivedAt) {
        return "{\"from\":\"" + escJson(sender) + "\","
             + "\"body\":\"" + escJson(body) + "\","
             + "\"receivedAt\":" + receivedAt + "}";
    }

    private String escJson(String s) {
        if (s == null) return "";
        return s.replace("\\", "\\\\").replace("\"", "\\\"")
                .replace("\n", "\\n").replace("\r", "\\r").replace("\t", "\\t");
    }

    private String hmacSha256(String secret, String data) throws Exception {
        if (secret == null || secret.isEmpty()) return "no-secret";
        Mac mac = Mac.getInstance("HmacSHA256");
        mac.init(new SecretKeySpec(secret.getBytes(StandardCharsets.UTF_8), "HmacSHA256"));
        byte[] b = mac.doFinal(data.getBytes(StandardCharsets.UTF_8));
        StringBuilder sb = new StringBuilder();
        for (byte byt : b) sb.append(String.format("%02x", byt));
        return sb.toString();
    }
}
