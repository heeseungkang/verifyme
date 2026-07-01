package kr.verifyme.smsreceiver;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.ContentResolver;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.ServiceInfo;
import android.database.ContentObserver;
import android.database.Cursor;
import android.net.Uri;
import android.os.Build;
import android.os.Handler;
import android.os.IBinder;
import android.os.Looper;
import android.os.PowerManager;
import android.util.Log;

import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.text.SimpleDateFormat;
import java.util.Date;
import java.util.List;
import java.util.Locale;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import javax.crypto.Mac;
import javax.crypto.spec.SecretKeySpec;

/**
 * ContentObserver 기반 RCS/SMS 감지 서비스.
 *
 * android.provider.Telephony.SMS_RECEIVED 브로드캐스트는 RCS(채팅+)를
 * 포함하지 않는다. 그러나 삼성 메시지·LG 메시지·통신사 채팅+ 앱은
 * RCS 수신 시 표준 Telephony MmsSms DB(content://sms)에도 기록하므로,
 * ContentObserver로 DB 변경을 감시하면 RCS를 감지할 수 있다.
 *
 * ※ Google Messages의 순수 RCS는 자체 DB를 사용하므로 이 방식으로
 *    감지되지 않을 수 있다. 국내 채팅+(KT/SKT/LGU+) 환경에서는 동작한다.
 *
 * 동작:
 *  1. 서비스 시작 시 content://sms URI에 ContentObserver 등록
 *  2. DB 변경 감지 시 → 마지막 확인 시각 이후 추가된 수신 메시지 조회
 *  3. 새 메시지가 있으면 로그 저장 + webhook 전송
 *  4. BOOT_COMPLETED 시 SmsBroadcastReceiver가 이 서비스를 재시작한다
 */
public class SmsObserverService extends Service {
    private static final String TAG           = "SmsObserverService";
    private static final String PREFS         = "sms_receiver_prefs";
    private static final String KEY_LAST      = "observer_last_check";
    private static final String NOTIF_CHANNEL = "sms_observer_fg";
    private static final int    NOTIF_ID      = 1001;

    // 기본 webhook URL — build-apk.sh 실행 시 WEBHOOK_BASE_URL 환경변수로 교체됩니다.
    // Remix 후 build-apk.sh를 통해 빌드하면 이 값이 자동으로 치환됩니다.
    private static final String DEFAULT_WEBHOOK_BASE_URL = "https://api.verify.me.kr";

    private static final Uri URI_SMS     = Uri.parse("content://sms");

    private ContentObserver observer;
    private final Handler   handler  = new Handler(Looper.getMainLooper());
    private final ExecutorService exec = Executors.newSingleThreadExecutor();

    // -----------------------------------------------------------------------

    @Override
    public void onCreate() {
        super.onCreate();
        createNotificationChannel();
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        // 포그라운드 서비스로 즉시 승격 — OS가 백그라운드에서 종료하지 못하게 함.
        // targetSdk 34(Android 14)+ 는 startForeground() 에 타입을 명시해야 한다.
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
            startForeground(NOTIF_ID, buildNotification(),
                ServiceInfo.FOREGROUND_SERVICE_TYPE_REMOTE_MESSAGING);
        } else {
            startForeground(NOTIF_ID, buildNotification());
        }
        registerObserver();
        return START_STICKY;          // 시스템이 강제 종료해도 자동 재시작
    }

    private void createNotificationChannel() {
        NotificationChannel ch = new NotificationChannel(
            NOTIF_CHANNEL, "SMS 수신 대기", NotificationManager.IMPORTANCE_LOW);
        ch.setDescription("수신 SMS/RCS를 서버로 자동 전달하는 상시 서비스");
        ch.setShowBadge(false);
        NotificationManager nm = (NotificationManager) getSystemService(NOTIFICATION_SERVICE);
        if (nm != null) nm.createNotificationChannel(ch);
    }

    private Notification buildNotification() {
        Intent openApp = new Intent(this, MainActivity.class);
        openApp.setFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP);
        PendingIntent pi = PendingIntent.getActivity(this, 0, openApp,
            PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
        return new Notification.Builder(this, NOTIF_CHANNEL)
            .setContentTitle("SMS 수신 대기 중")
            .setContentText("문자 수신 시 서버로 자동 전달합니다")
            .setSmallIcon(android.R.drawable.ic_dialog_email)
            .setContentIntent(pi)
            .setOngoing(true)
            .build();
    }

    private synchronized void registerObserver() {
        if (observer != null) return;

        // 서비스 최초 시작 기준점 설정 — 이전에 수신된 메시지 재전송 방지
        SharedPreferences prefs = getSharedPreferences(PREFS, MODE_PRIVATE);
        if (!prefs.contains(KEY_LAST)) {
            prefs.edit().putLong(KEY_LAST, System.currentTimeMillis()).apply();
        }

        observer = new ContentObserver(handler) {
            @Override
            public void onChange(boolean selfChange) {
                onChange(selfChange, null);
            }
            @Override
            public void onChange(boolean selfChange, Uri changedUri) {
                // 화면 꺼짐(Doze) 상태에서 네트워크 콜이 끝나기 전에 장치가 다시
                // 잠들지 않도록 partial WakeLock을 잡고 처리 완료 후 해제한다.
                PowerManager pm = (PowerManager) getSystemService(Context.POWER_SERVICE);
                if (pm == null) return;
                final PowerManager.WakeLock wl = pm.newWakeLock(
                    PowerManager.PARTIAL_WAKE_LOCK, "smsreceiver:observer");
                wl.acquire(60_000L);
                exec.execute(() -> {
                    try { checkNewMessages(changedUri); }
                    finally { if (wl.isHeld()) wl.release(); }
                });
            }
        };
        getContentResolver().registerContentObserver(URI_SMS, true, observer);
        Log.i(TAG, "ContentObserver registered — watching content://sms for RCS/SMS");
    }

    // -----------------------------------------------------------------------
    // DB에서 새 수신 메시지를 조회해 webhook으로 전송한다
    // -----------------------------------------------------------------------
    private void checkNewMessages(Uri changedUri) {
        // changedUri가 개별 행 URI면 직접 조회 시도 (content://sms/inbox/123)
        if (changedUri != null) {
            List<String> segs = changedUri.getPathSegments();
            if (segs != null && segs.size() >= 2) {
                tryDirectUri(changedUri);
            }
        }
        checkNewMessages();
    }

    /** 변경된 특정 행 URI를 직접 조회 (타임스탬프 우회, RCS 즉시 감지) */
    private void tryDirectUri(Uri uri) {
        SharedPreferences prefs = getSharedPreferences(PREFS, MODE_PRIVATE);
        String webhookUrl = prefs.getString("webhook_url", DEFAULT_WEBHOOK_BASE_URL + "/api/v1/sms/webhook");
        String secret = prefs.getString("webhook_secret", "");
        try {
            Cursor c = getContentResolver().query(
                uri,
                new String[]{ "address", "body", "subject", "date", "type" },
                null, null, null
            );
            if (c == null) return;
            if (c.moveToFirst()) {
                int type = 0;
                try { type = (int) c.getLong(c.getColumnIndexOrThrow("type")); } catch (Exception ignored) {}
                if (type == 2 || type == 3) { c.close(); return; } // 발신/임시저장 제외
                String address = safeString(c, "address");
                String body    = safeString(c, "body");
                if (body.isEmpty()) body = safeString(c, "subject");
                long   date    = c.getLong(c.getColumnIndexOrThrow("date"));
                // 이미 타임스탬프 스캔에서 처리될 수 있으므로 last_check보다 새 것만
                long lastCheck = prefs.getLong(KEY_LAST, 0);
                if (date > lastCheck) {
                    saveLog(prefs, "[RCS/직접]", address, body, date);
                    sendWebhook(prefs, webhookUrl, secret, address, body, date);
                    prefs.edit().putLong(KEY_LAST, date + 1).apply();
                }
            }
            c.close();
        } catch (Exception e) {
            Log.d(TAG, "tryDirectUri failed for " + uri + ": " + e.getMessage());
        }
    }

    private void checkNewMessages() {
        SharedPreferences prefs = getSharedPreferences(PREFS, MODE_PRIVATE);
        long lastCheck = prefs.getLong(KEY_LAST, System.currentTimeMillis());

        String webhookUrl = prefs.getString("webhook_url", "");
        if (webhookUrl.isEmpty()) {
            webhookUrl = DEFAULT_WEBHOOK_BASE_URL + "/api/v1/sms/webhook";
            prefs.edit().putString("webhook_url", webhookUrl).apply();
        }
        String secret = prefs.getString("webhook_secret", "");

        // type != 2(발신) AND type != 3(임시저장) → 수신함 전체
        // 삼성 채팅+(RCS)은 type=1이 아닌 Samsung 전용 type 값을 쓸 수 있어
        // type=1 고정 필터를 제거하고 발신/임시저장만 배제한다.
        Cursor cursor = null;
        try {
            cursor = getContentResolver().query(
                URI_SMS,
                new String[]{ "address", "body", "subject", "date", "type" },
                "date > ? AND type != 2 AND type != 3",
                new String[]{ String.valueOf(lastCheck) },
                "date ASC"
            );
            if (cursor == null) return;

            long newestDate = lastCheck;
            int processed   = 0;

            while (cursor.moveToNext()) {
                String address = safeString(cursor, "address");
                // RCS 일부는 body가 비어 있고 subject에 내용이 담길 수 있다
                String body    = safeString(cursor, "body");
                if (body.isEmpty()) body = safeString(cursor, "subject");
                long   date    = cursor.getLong(cursor.getColumnIndexOrThrow("date"));

                if (date > newestDate) newestDate = date;

                // 로그 기록 (RCS 태그 포함)
                saveLog(prefs, "[RCS/SMS]", address, body, date);

                // webhook 전송
                sendWebhook(prefs, webhookUrl, secret, address, body, date);
                processed++;
            }

            if (newestDate > lastCheck) {
                prefs.edit().putLong(KEY_LAST, newestDate + 1).apply();
            }

            if (processed > 0) Log.i(TAG, "Processed " + processed + " new RCS/SMS message(s)");

        } catch (Exception e) {
            Log.e(TAG, "checkNewMessages error: " + e.getMessage(), e);
        } finally {
            if (cursor != null) cursor.close();
        }
    }

    private String safeString(Cursor cursor, String col) {
        try {
            int idx = cursor.getColumnIndex(col);
            return idx >= 0 ? (cursor.getString(idx) != null ? cursor.getString(idx) : "") : "";
        } catch (Exception e) { return ""; }
    }

    // -----------------------------------------------------------------------
    // 수신 로그 prefs 저장 (최근 10건 유지)
    // -----------------------------------------------------------------------
    static void saveLog(SharedPreferences prefs, String tag, String address, String body, long date) {
        String ts  = new SimpleDateFormat("MM-dd HH:mm:ss", Locale.KOREA).format(new Date(date));
        String snippet = body.length() > 80 ? body.substring(0, 80) + "…" : body;
        String entry   = tag + "[" + ts + "] " + address + ": " + snippet;

        String existing = prefs.getString("recent_log", "");
        String[] lines  = existing.isEmpty() ? new String[0] : existing.split("\n");
        StringBuilder sb = new StringBuilder(entry);
        for (int i = 0; i < Math.min(lines.length, 9); i++) sb.append("\n").append(lines[i]);
        prefs.edit().putString("recent_log", sb.toString()).apply();
    }

    // -----------------------------------------------------------------------
    // Webhook 전송
    // -----------------------------------------------------------------------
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
            conn.setRequestProperty("User-Agent", "VerifyMe-SmsReceiver/1.5");
            conn.setConnectTimeout(10000);
            conn.setReadTimeout(10000);
            conn.setDoOutput(true);
            byte[] bytes = payload.getBytes(StandardCharsets.UTF_8);
            conn.setFixedLengthStreamingMode(bytes.length);
            try (OutputStream os = conn.getOutputStream()) { os.write(bytes); }
            int code = conn.getResponseCode();
            conn.disconnect();

            String ts = new SimpleDateFormat("MM-dd HH:mm:ss", Locale.KOREA).format(new Date());
            String status = (code < 400 ? "✓" : "✗") + " [Observer] HTTP " + code + " ← " + from;
            prefs.edit().putString("last_delivery", "[" + ts + "] " + status).apply();
            Log.i(TAG, "Webhook → HTTP " + code + " from=" + from);

        } catch (Exception e) {
            Log.e(TAG, "sendWebhook failed: " + e.getMessage());
            String ts = new SimpleDateFormat("MM-dd HH:mm:ss", Locale.KOREA).format(new Date());
            prefs.edit().putString("last_delivery", "[" + ts + "] ✗ [Observer] 연결 실패: " + e.getMessage()).apply();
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

    // -----------------------------------------------------------------------

    @Override
    public IBinder onBind(Intent intent) { return null; }

    @Override
    public void onDestroy() {
        if (observer != null) {
            getContentResolver().unregisterContentObserver(observer);
            observer = null;
            Log.i(TAG, "ContentObserver unregistered");
        }
        exec.shutdownNow();
        super.onDestroy();
    }
}
