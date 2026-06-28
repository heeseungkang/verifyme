package kr.verifyme.smsreceiver;

import android.app.Notification;
import android.content.SharedPreferences;
import android.os.Bundle;
import android.service.notification.NotificationListenerService;
import android.service.notification.StatusBarNotification;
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

/**
 * NotificationListenerService 기반 삼성 채팅+(RCS) 수신.
 *
 * 삼성 채팅+는 IP 망을 사용하므로 SMS_RECEIVED 브로드캐스트가 발생하지 않는다.
 * ContentObserver로 DB 변경을 감지하는 방법 외에, Samsung Messages 앱이
 * 상단바에 띄우는 알림(Notification)을 가로채는 방법도 있다.
 *
 * 이 서비스는 두 방법 중 보조 수단으로 동작한다:
 *  - ContentObserver(SmsObserverService)가 DB에서 RCS를 읽지 못하는 경우에도
 *    알림 텍스트에서 발신자·내용을 추출해 webhook을 전송한다.
 *  - 중복 전송이 생길 수 있으나 서버가 동일 코드를 멱등 처리(중복 무시)한다.
 *
 * 활성화 조건: Settings → Notifications → Notification access → SMS수신기 → ON
 * (또는 설정 → 개인정보 보호 → 특별한 앱 접근 → 알림 접근 허용)
 *
 * 지원 패키지: Samsung Messages (com.samsung.android.messaging)
 */
public class SmsNotificationService extends NotificationListenerService {
    private static final String TAG = "SmsNotifService";
    private static final String PREFS = "sms_receiver_prefs";

    /** 삼성 메시지 앱 패키지명 */
    private static final String PKG_SAMSUNG = "com.samsung.android.messaging";
    /** LG 메시지 앱 (일부 기기) */
    private static final String PKG_LG      = "com.lge.message";
    /** SK텔레콤 T알림 / KT/LGU+ 채팅+ 앱 (기기에 따라 다름) */
    private static final String PKG_KT_RCS  = "com.kt.olleh.rcs";
    private static final String PKG_SKT_RCS = "com.skt.prod.rcs";
    private static final String PKG_LGU_RCS = "com.lguplus.lguplus";

    private final ExecutorService exec = Executors.newSingleThreadExecutor();

    @Override
    public void onNotificationPosted(StatusBarNotification sbn) {
        if (sbn == null) return;

        final String pkg = sbn.getPackageName();
        if (!isSmsPackage(pkg)) return;

        Notification notif = sbn.getNotification();
        if (notif == null) return;

        Bundle extras = notif.extras;
        if (extras == null) return;

        // android.title = 발신자 번호 / 이름
        // android.text  = 메시지 내용 (단일 메시지인 경우)
        // android.bigText or android.textLines = 긴 내용
        String sender = extras.getString(Notification.EXTRA_TITLE, "");
        CharSequence textCS = extras.getCharSequence(Notification.EXTRA_TEXT);
        String body = (textCS != null) ? textCS.toString() : "";

        // bigText 우선 시도 (내용이 더 길 수 있음)
        CharSequence bigText = extras.getCharSequence(Notification.EXTRA_BIG_TEXT);
        if (bigText != null && bigText.length() > body.length()) {
            body = bigText.toString();
        }

        if (sender.isEmpty() && body.isEmpty()) return;

        final long receivedAt = sbn.getPostTime();
        final String finalSender = sender;
        final String finalBody   = body;
        final String finalPkg    = pkg;

        Log.i(TAG, "알림 수신 [" + finalPkg + "] from=" + finalSender + " body=" + finalBody.substring(0, Math.min(finalBody.length(), 60)));

        SharedPreferences prefs = getSharedPreferences(PREFS, MODE_PRIVATE);

        String webhookUrl = prefs.getString("webhook_url", "");
        if (webhookUrl.isEmpty()) webhookUrl = "https://api.verify.me.kr/api/v1/sms/webhook";
        final String finalUrl = webhookUrl;
        final String secret   = prefs.getString("webhook_secret", "");

        // 로그 저장
        SmsObserverService.saveLog(prefs, "[RCS-알림]", finalSender, finalBody, receivedAt);

        exec.execute(() -> sendWebhook(prefs, finalUrl, secret, finalSender, finalBody, receivedAt));
    }

    private boolean isSmsPackage(String pkg) {
        return PKG_SAMSUNG.equals(pkg)
            || PKG_LG.equals(pkg)
            || PKG_KT_RCS.equals(pkg)
            || PKG_SKT_RCS.equals(pkg)
            || PKG_LGU_RCS.equals(pkg);
    }

    private void sendWebhook(SharedPreferences prefs, String webhookUrl, String secret,
                              String from, String body, long receivedAt) {
        try {
            String payload = "{\"from\":\"" + escJson(from) + "\","
                           + "\"body\":\"" + escJson(body) + "\","
                           + "\"receivedAt\":" + receivedAt + "}";
            String sig = hmac(secret, payload);

            URL url = new URL(webhookUrl);
            HttpURLConnection conn = (HttpURLConnection) url.openConnection();
            conn.setRequestMethod("POST");
            conn.setRequestProperty("Content-Type", "application/json; charset=utf-8");
            conn.setRequestProperty("X-Signature", "sha256=" + sig);
            conn.setRequestProperty("User-Agent", "VerifyMe-SmsReceiver/1.7");
            conn.setConnectTimeout(10000);
            conn.setReadTimeout(10000);
            conn.setDoOutput(true);
            byte[] bytes = payload.getBytes(StandardCharsets.UTF_8);
            conn.setFixedLengthStreamingMode(bytes.length);
            try (OutputStream os = conn.getOutputStream()) { os.write(bytes); }
            int code = conn.getResponseCode();
            conn.disconnect();

            String ts     = new SimpleDateFormat("MM-dd HH:mm:ss", Locale.KOREA).format(new Date());
            String status = (code < 400 ? "✓" : "✗") + " [RCS-알림] HTTP " + code + " ← " + from;
            prefs.edit().putString("last_delivery", "[" + ts + "] " + status).apply();
            Log.i(TAG, "Webhook → HTTP " + code + " from=" + from);

        } catch (Exception e) {
            Log.e(TAG, "sendWebhook failed: " + e.getMessage());
        }
    }

    private static String escJson(String s) {
        if (s == null) return "";
        return s.replace("\\", "\\\\").replace("\"", "\\\"")
                .replace("\n", "\\n").replace("\r", "\\r").replace("\t", "\\t");
    }

    private static String hmac(String secret, String data) {
        try {
            if (secret == null || secret.isEmpty()) return "no-secret";
            Mac mac = Mac.getInstance("HmacSHA256");
            mac.init(new SecretKeySpec(secret.getBytes(StandardCharsets.UTF_8), "HmacSHA256"));
            byte[] b = mac.doFinal(data.getBytes(StandardCharsets.UTF_8));
            StringBuilder sb = new StringBuilder();
            for (byte byt : b) sb.append(String.format("%02x", byt));
            return sb.toString();
        } catch (Exception e) { return "error"; }
    }

    @Override
    public void onDestroy() {
        exec.shutdownNow();
        super.onDestroy();
    }
}
