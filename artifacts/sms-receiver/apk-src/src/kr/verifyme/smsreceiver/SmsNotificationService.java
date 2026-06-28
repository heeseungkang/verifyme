package kr.verifyme.smsreceiver;

import android.app.Notification;
import android.content.SharedPreferences;
import android.os.Build;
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

        // EXTRA_TITLE은 연락처 이름일 수 있다.
        // 실제 전화번호는 EXTRA_PEOPLE_LIST (API 28+) 또는 EXTRA_PEOPLE에서 추출한다.
        String rawTitle = extras.getString(Notification.EXTRA_TITLE, "");
        String sender   = extractSenderPhone(extras, rawTitle);

        CharSequence textCS = extras.getCharSequence(Notification.EXTRA_TEXT);
        String body = (textCS != null) ? textCS.toString() : "";
        CharSequence bigText = extras.getCharSequence(Notification.EXTRA_BIG_TEXT);
        if (bigText != null && bigText.length() > body.length()) body = bigText.toString();

        if (body.isEmpty()) return;

        final long receivedAt = sbn.getPostTime();
        final String finalPkg = pkg;

        // 전화번호를 특정하지 못하면 서버가 400을 반환하므로 전송 자체를 건너뛴다.
        // SmsObserverService(ContentObserver)가 DB에서 정확한 번호로 처리한다.
        if (sender == null) {
            Log.w(TAG, "알림[" + finalPkg + "] 발신번호 불명 (연락처명=" + rawTitle + ") — 건너뜀, DB 경로가 처리");
            return;
        }

        final String finalSender = sender;
        final String finalBody   = body;
        Log.i(TAG, "알림 수신 [" + finalPkg + "] from=" + finalSender + " body=" + finalBody.substring(0, Math.min(finalBody.length(), 60)));

        SharedPreferences prefs = getSharedPreferences(PREFS, MODE_PRIVATE);

        String webhookUrl = prefs.getString("webhook_url", "");
        if (webhookUrl.isEmpty()) webhookUrl = "https://api.verify.me.kr/api/v1/sms/webhook";
        final String finalUrl = webhookUrl;
        final String secret   = prefs.getString("webhook_secret", "");

        SmsObserverService.saveLog(prefs, "[RCS-알림]", finalSender, finalBody, receivedAt);

        exec.execute(() -> sendWebhook(prefs, finalUrl, secret, finalSender, finalBody, receivedAt));
    }

    /**
     * 알림 extras에서 실제 발신 전화번호를 추출한다.
     *
     * Samsung Messages는 연락처에 저장된 발신자를 EXTRA_TITLE에 이름으로 표기하므로
     * EXTRA_PEOPLE_LIST (API 28+) / EXTRA_PEOPLE (deprecated) 에서 "tel:" URI를 꺼낸다.
     *
     * @return 9자리 이상 전화번호 문자열, 또는 알 수 없을 때 null
     */
    private String extractSenderPhone(Bundle extras, String titleFallback) {
        // 1) EXTRA_PEOPLE_LIST (API 28+) — Person.getUri() = "tel:XXXXX"
        //    raw 타입으로 꺼낸 뒤 instanceof로 안전하게 처리 (unchecked cast 컴파일 오류 회피)
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
            try {
                @SuppressWarnings("rawtypes")
                java.util.ArrayList rawList =
                    extras.getParcelableArrayList(Notification.EXTRA_PEOPLE_LIST);
                if (rawList != null) {
                    for (Object item : rawList) {
                        if (item instanceof android.app.Person) {
                            String uri = ((android.app.Person) item).getUri();
                            if (uri != null && uri.startsWith("tel:")) {
                                String num = uri.substring(4).replaceAll("[^0-9+]", "");
                                if (num.length() >= 9) return num;
                            }
                        }
                    }
                }
            } catch (Exception ignored) {}
        }
        // 2) EXTRA_PEOPLE (deprecated, String 배열 "tel:XXXXX")
        try {
            String[] people = extras.getStringArray(Notification.EXTRA_PEOPLE);
            if (people != null) {
                for (String p : people) {
                    if (p != null && p.startsWith("tel:")) {
                        String num = p.substring(4).replaceAll("[^0-9+]", "");
                        if (num.length() >= 9) return num;
                    }
                }
            }
        } catch (Exception ignored) {}
        // 3) EXTRA_TITLE이 이미 전화번호 형태인 경우 (연락처 미등록 발신자)
        if (titleFallback != null) {
            String cleaned = titleFallback.replaceAll("[^0-9+]", "");
            if (cleaned.length() >= 9) return cleaned;
        }
        return null; // 번호 불명 → 호출부에서 skip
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
