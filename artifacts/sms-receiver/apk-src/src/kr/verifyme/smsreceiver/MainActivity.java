package kr.verifyme.smsreceiver;

import android.Manifest;
import android.app.Activity;
import android.content.ComponentName;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.database.Cursor;
import android.net.Uri;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.os.PowerManager;
import android.provider.Settings;
import android.provider.Telephony;
import android.text.TextUtils;
import android.widget.Button;
import android.widget.EditText;
import android.widget.TextView;
import android.widget.Toast;

import java.io.OutputStream;
import java.io.PrintWriter;
import java.io.StringWriter;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.text.SimpleDateFormat;
import java.util.ArrayList;
import java.util.Date;
import java.util.List;
import java.util.Locale;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import javax.crypto.Mac;
import javax.crypto.spec.SecretKeySpec;

public class MainActivity extends Activity {
    private static final int SMS_PERM_CODE = 100;
    private static final String PREFS = "sms_receiver_prefs";
    private static final long LOG_REFRESH_INTERVAL_MS = 2000;

    private static final String DEFAULT_WEBHOOK_URL    = "__WEBHOOK_URL__";
    private static final String DEFAULT_WEBHOOK_SECRET = "__WEBHOOK_SECRET__";

    private EditText etWebhookUrl, etSecret;
    private TextView tvPermStatus, tvStatus, tvLog;
    private SharedPreferences prefs;
    private boolean permissionRequested = false;   // SMS 권한 요청 1회 제한 (ANR 방지)
    private final ExecutorService executor = Executors.newSingleThreadExecutor();
    private final Handler mainHandler = new Handler(Looper.getMainLooper());

    private final Runnable logRefresher = new Runnable() {
        @Override public void run() {
            refreshLog();
            mainHandler.postDelayed(this, LOG_REFRESH_INTERVAL_MS);
        }
    };

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        // 크래시 진단: 잡히지 않은 예외의 스택을 prefs에 저장 → 다음 실행 시 로그에 표시.
        // (기기 logcat 없이 원인을 파악하기 위함. 저장 후 기존 핸들러로 위임해
        //  Android 표준 "앱 중단" 동작은 그대로 유지)
        installCrashHandler();

        super.onCreate(savedInstanceState);
        setContentView(R.layout.activity_main);

        prefs = getSharedPreferences(PREFS, MODE_PRIVATE);

        if (prefs.getString("webhook_url", "").isEmpty()) {
            prefs.edit()
                .putString("webhook_url", DEFAULT_WEBHOOK_URL)
                .putString("webhook_secret", DEFAULT_WEBHOOK_SECRET)
                .apply();
        }

        tvPermStatus = findViewById(R.id.tvPermStatus);
        etWebhookUrl = findViewById(R.id.etWebhookUrl);
        etSecret     = findViewById(R.id.etSecret);
        tvStatus     = findViewById(R.id.tvStatus);
        tvLog        = findViewById(R.id.tvLog);

        etWebhookUrl.setText(prefs.getString("webhook_url", DEFAULT_WEBHOOK_URL));
        etSecret.setText(prefs.getString("webhook_secret", DEFAULT_WEBHOOK_SECRET));

        // 직전 실행에서 크래시가 저장돼 있으면 로그 영역에 표시 (1회)
        String lastCrash = prefs.getString("last_crash", "");
        if (!lastCrash.isEmpty()) {
            prefs.edit()
                .putString("recent_log", "⚠ 직전 실행 크래시 (개발자 전달용):\n" + lastCrash)
                .remove("last_crash")
                .apply();
        }

        findViewById(R.id.btnSave).setOnClickListener(v -> saveSettings());
        findViewById(R.id.btnTest).setOnClickListener(v -> sendTestWebhook());
        findViewById(R.id.btnReadSms).setOnClickListener(v -> readSmsFromInbox());
    }

    /** 잡히지 않은 예외를 prefs("last_crash")에 저장한 뒤 기존 핸들러로 위임 */
    private void installCrashHandler() {
        final Thread.UncaughtExceptionHandler prev = Thread.getDefaultUncaughtExceptionHandler();
        Thread.setDefaultUncaughtExceptionHandler((thread, throwable) -> {
            try {
                StringWriter sw = new StringWriter();
                throwable.printStackTrace(new PrintWriter(sw));
                getSharedPreferences(PREFS, MODE_PRIVATE).edit()
                    .putString("last_crash", sw.toString()).apply();
            } catch (Throwable ignored) {}
            if (prev != null) prev.uncaughtException(thread, throwable);
        });
    }

    @Override
    protected void onResume() {
        super.onResume();
        updatePermissionStatus();
        mainHandler.post(logRefresher);
    }

    @Override
    protected void onPause() {
        super.onPause();
        mainHandler.removeCallbacks(logRefresher);
    }

    /** 권한 상태 확인, SmsObserverService 시작, 알림 접근 권한 안내 */
    private void updatePermissionStatus() {
        try {
            updatePermissionStatusInner();
        } catch (Throwable th) {
            // 시작 경로에서 예외가 나도 앱이 죽지 않도록 잡아 로그에 남긴다
            StringWriter sw = new StringWriter();
            th.printStackTrace(new PrintWriter(sw));
            try {
                prefs.edit().putString("recent_log", "⚠ 권한확인 오류:\n" + sw).apply();
            } catch (Throwable ignored) {}
            setPermStatus("⚠ 권한 확인 중 오류 — 로그 확인", "#FFEBEE");
        }
    }

    private void updatePermissionStatusInner() {
        boolean hasReceive = checkSelfPermission(Manifest.permission.RECEIVE_SMS) == PackageManager.PERMISSION_GRANTED;
        boolean hasRead    = checkSelfPermission(Manifest.permission.READ_SMS)     == PackageManager.PERMISSION_GRANTED;
        boolean hasNotif   = isNotificationListenerEnabled();
        boolean smsOk      = hasReceive && hasRead;

        StringBuilder sb = new StringBuilder();

        if (smsOk) {
            sb.append("✅ SMS 권한 허용됨 — 수신 대기 중 (SMS+RCS)\n");
            try { startForegroundService(new Intent(this, SmsObserverService.class)); } catch (Exception ignored) {}
        } else {
            List<String> missing = new ArrayList<>();
            if (!hasReceive) missing.add("RECEIVE_SMS");
            if (!hasRead)    missing.add("READ_SMS");
            sb.append("⚠ SMS 권한 없음: ").append(String.join(", ", missing)).append("\n");
            sb.append("  → 이 칸을 눌러 [앱 정보 → 권한]에서 SMS를 허용하세요\n");

            // SMS는 '제한된 권한'이라 사이드로드 앱에서는 권한 팝업이 즉시 거부될
            // 수 있다. 매 onResume마다 재요청하면 콜백→재요청 무한 루프로 ANR이
            // 발생하므로, 요청은 최초 1회로 제한하고 이후엔 앱 정보 화면으로 유도한다.
            if (!permissionRequested) {
                permissionRequested = true;
                try { requestPermissions(missing.toArray(new String[0]), SMS_PERM_CODE); } catch (Exception ignored) {}
            }
        }

        // 알림 접근 권한 안내 (삼성 채팅+ RCS를 알림으로도 잡기 위해 필요)
        if (hasNotif) {
            sb.append("✅ 알림 접근 허용됨 — 채팅+ RCS 알림 감지 활성");
        } else {
            sb.append("⚠ 알림 접근 미허용 — 채팅+ RCS 알림 감지 비활성\n")
              .append("  → SMS 허용 후 이 칸을 눌러 알림 접근도 켜세요");
        }

        // 배터리 최적화 예외 여부 확인 — 미예외 시 Doze에서 WakeLock이 있어도
        // 네트워크가 간헐적으로 차단될 수 있으므로 반드시 예외 추가 권장
        PowerManager pm = (PowerManager) getSystemService(POWER_SERVICE);
        boolean batteryOk = pm != null && pm.isIgnoringBatteryOptimizations(getPackageName());
        if (!batteryOk) {
            sb.append("\n⚡ 배터리 최적화 예외 미설정 — 화면 꺼짐 시 간헐 차단 가능\n");
            sb.append("  → 이 칸을 눌러 [배터리 최적화 제외]를 허용하세요");
        } else {
            sb.append("\n✅ 배터리 최적화 예외 설정됨");
        }

        // 배경색: 모두 완전하면 녹색, 배터리만 미설정이면 노랑, SMS 없으면 빨강
        String bg = !smsOk ? "#FFEBEE"
                  : !batteryOk ? "#FFF9C4"
                  : (hasNotif ? "#E8F5E9" : "#FFF9C4");
        setPermStatus(sb.toString(), bg);

        // 칸 클릭: 우선순위 SMS → 배터리 최적화 → 알림 접근
        tvPermStatus.setOnClickListener(v -> {
            if (!smsOk) {
                openAppDetailsSettings();
            } else if (!batteryOk) {
                requestBatteryOptimizationExemption();
            } else {
                try {
                    startActivity(new Intent(Settings.ACTION_NOTIFICATION_LISTENER_SETTINGS));
                } catch (Exception e) {
                    Toast.makeText(this, "설정 → 알림 → 알림 접근 허용에서 SMS수신기를 켜세요", Toast.LENGTH_LONG).show();
                }
            }
        });
    }

    /** 앱 정보(권한) 화면으로 이동 — 제한 권한(SMS)을 수동 허용하도록 유도 */
    private void openAppDetailsSettings() {
        try {
            Intent i = new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS,
                Uri.parse("package:" + getPackageName()));
            i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            startActivity(i);
            Toast.makeText(this, "권한 → SMS → 허용 으로 설정하세요", Toast.LENGTH_LONG).show();
        } catch (Exception e) {
            Toast.makeText(this, "설정 → 앱 → SMS수신기 → 권한 → SMS 허용", Toast.LENGTH_LONG).show();
        }
    }

    /** 배터리 최적화 예외 요청 — Doze 모드에서도 네트워크 차단 없이 동작하게 */
    private void requestBatteryOptimizationExemption() {
        try {
            Intent i = new Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS,
                Uri.parse("package:" + getPackageName()));
            startActivity(i);
        } catch (Exception e) {
            // 일부 기기(Samsung DeX 등)에서 직접 요청이 막히면 일반 배터리 설정 화면으로
            try {
                startActivity(new Intent(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS));
            } catch (Exception e2) {
                Toast.makeText(this,
                    "설정 → 배터리 → 배터리 사용량 최적화 → SMS수신기 → 최적화 안함",
                    Toast.LENGTH_LONG).show();
            }
        }
    }

    /** NotificationListenerService 활성화 여부 확인 */
    private boolean isNotificationListenerEnabled() {
        try {
            String flat = Settings.Secure.getString(getContentResolver(), "enabled_notification_listeners");
            if (flat == null || flat.isEmpty()) return false;
            String pkg = getPackageName();
            for (String comp : flat.split(":")) {
                if (comp.startsWith(pkg + "/")) return true;
            }
        } catch (Exception ignored) {}
        return false;
    }

    private void refreshLog() {
        String log = prefs.getString("recent_log", "");
        tvLog.setText(log.isEmpty() ? "(수신된 SMS/RCS 없음)" : log);

        String delivery = prefs.getString("last_delivery", "");
        if (!delivery.isEmpty()) {
            boolean ok = delivery.contains("✓");
            setStatus(delivery, ok ? "#E8F5E9" : "#FFEBEE");
        }
    }

    private void saveSettings() {
        String url    = etWebhookUrl.getText().toString().trim();
        String secret = etSecret.getText().toString().trim();
        prefs.edit().putString("webhook_url", url).putString("webhook_secret", secret).apply();
        Toast.makeText(this, "저장되었습니다", Toast.LENGTH_SHORT).show();
        setStatus("설정 저장됨 — SMS/RCS 수신 대기 중", "#E8F5E9");
    }

    // -----------------------------------------------------------------------
    // 받은편지함 읽어오기 — SMS + RCS 모두 시도
    // -----------------------------------------------------------------------
    private void readSmsFromInbox() {
        boolean hasRead    = checkSelfPermission(Manifest.permission.READ_SMS)     == PackageManager.PERMISSION_GRANTED;
        boolean hasReceive = checkSelfPermission(Manifest.permission.RECEIVE_SMS)  == PackageManager.PERMISSION_GRANTED;

        if (!hasRead || !hasReceive) {
            StringBuilder msg = new StringBuilder("📵 문자 읽어오기 실패 — 권한 부족\n\n");
            if (!hasReceive) msg.append("• RECEIVE_SMS 권한 없음 → SMS 수신 자체가 차단됨\n");
            if (!hasRead)    msg.append("• READ_SMS 권한 없음 → 받은편지함 조회 불가\n");
            msg.append("\n해결 방법:\n"
                + "1. 스마트폰 설정 → 앱 → SMS수신기\n"
                + "2. 권한 → SMS → 허용\n"
                + "3. 앱으로 돌아오면 자동 반영됩니다");
            tvLog.setText(msg.toString());
            setPermStatus("⚠ SMS 권한 없음\n부족: "
                + (!hasReceive ? "RECEIVE_SMS " : "") + (!hasRead ? "READ_SMS" : ""), "#FFEBEE");
            // SMS는 제한 권한이라 사이드로드 앱에서는 팝업이 안 뜬다 → 앱 정보(권한) 화면으로 유도
            openAppDetailsSettings();
            return;
        }

        StringBuilder result = new StringBuilder();
        int totalCount = 0;

        // ── content://sms 전체 조회 (SMS + 삼성 채팅+ RCS) ───────────────────
        // 삼성 채팅+(RCS)는 type=1이 아닌 Samsung 전용 type 값을 사용할 수 있다.
        // type != 2(발신) AND type != 3(임시저장) 으로 수신 메시지 전체를 가져온다.
        try {
            Cursor c = getContentResolver().query(
                Uri.parse("content://sms"),
                new String[]{ "address", "body", "subject", "date", "type" },
                "type != 2 AND type != 3",
                null,
                "date DESC"
            );
            if (c != null) {
                int smsCnt = 0;
                SimpleDateFormat sdf = new SimpleDateFormat("MM-dd HH:mm:ss", Locale.KOREA);
                StringBuilder section = new StringBuilder();
                while (c.moveToNext() && smsCnt < 30) {
                    String addr    = safeCol(c, "address");
                    // body가 비어 있으면 subject로 대체 (RCS 일부 메시지 패턴)
                    String body    = safeCol(c, "body");
                    if (body.isEmpty()) body = safeCol(c, "subject");
                    long   date    = safeLong(c, "date");
                    int    type    = (int) safeLong(c, "type");

                    // type 표시: 1=수신, 4=발신대기, 6=큐, 삼성RCS=기타
                    String typeTag = (type == 1) ? "" : " [type=" + type + "]";

                    section.append("[").append(sdf.format(new Date(date))).append("]")
                           .append(typeTag).append(" ")
                           .append(addr).append(": ")
                           .append(body.isEmpty() ? "(내용없음)" :
                               (body.length() > 80 ? body.substring(0, 80) + "…" : body))
                           .append("\n");
                    smsCnt++;
                }
                c.close();
                if (smsCnt > 0) {
                    result.append("📱 [SMS/채팅+ RCS — content://sms] ").append(smsCnt).append("건\n");
                    result.append(section);
                    totalCount += smsCnt;
                } else {
                    result.append("📱 [content://sms] 수신 메시지 없음\n");
                }
            }
        } catch (SecurityException se) {
            result.append("🔒 content://sms SecurityException: ").append(se.getMessage()).append("\n");
        } catch (Exception e) {
            result.append("⚠ content://sms 조회 오류: ").append(e.getMessage()).append("\n");
        }

        result.append("\n");

        // ── content://mms-sms/conversations — 스레드별 최신 메시지 내용 ──────
        // conversations URI에서 snippet 컬럼으로 각 스레드의 마지막 메시지를 표시
        try {
            Uri convUri = Uri.parse("content://mms-sms/conversations?simple=true");
            Cursor c = getContentResolver().query(convUri, null, null, null, "date DESC");
            if (c != null && c.getCount() > 0) {
                SimpleDateFormat sdf = new SimpleDateFormat("MM-dd HH:mm:ss", Locale.KOREA);
                StringBuilder section = new StringBuilder();
                int thrCnt = 0;
                while (c.moveToNext() && thrCnt < 10) {
                    // conversations 스키마: thread_id, date, message_count, snippet, recipient_ids...
                    String snippet   = safeCol(c, "snippet");
                    String recipient = safeCol(c, "recipient_ids");
                    long   date      = safeLong(c, "date");
                    // date가 초 단위로 저장된 경우 밀리초 변환
                    if (date > 0 && date < 10_000_000_000L) date *= 1000L;
                    String dateStr = date > 0 ? sdf.format(new Date(date)) : "날짜미상";
                    section.append("[").append(dateStr).append("] ")
                           .append(recipient).append(": ")
                           .append(snippet.isEmpty() ? "(내용없음)" :
                               (snippet.length() > 80 ? snippet.substring(0, 80) + "…" : snippet))
                           .append("\n");
                    thrCnt++;
                }
                c.close();
                result.append("💬 [MMS/RCS 스레드 — content://mms-sms] ").append(thrCnt).append("건\n");
                result.append(section);
            } else {
                result.append("💬 [content://mms-sms] 대화 없음\n");
                if (c != null) c.close();
            }
        } catch (Exception e) {
            result.append("💬 [content://mms-sms] 조회 불가: ").append(e.getMessage()).append("\n");
        }

        result.append("\n");

        // ── 삼성 전용 URI 진단 (비공개 API 접근 가능 여부 확인) ───────────────
        result.append("🔬 [삼성 전용 URI 진단]\n");
        String[] samsungUris = {
            "content://com.samsung.rcs.im/chat_message",
            "content://com.samsung.android.messaging/messages",
            "content://com.sec.sms/sms"
        };
        for (String uriStr : samsungUris) {
            try {
                Cursor sc = getContentResolver().query(Uri.parse(uriStr), null, null, null, null);
                if (sc != null) {
                    int cnt = sc.getCount();
                    String cols = TextUtils.join(", ", sc.getColumnNames());
                    sc.close();
                    result.append("  ✅ ").append(uriStr).append("\n")
                          .append("     → ").append(cnt).append("건 / 컬럼: ").append(cols, 0, Math.min(cols.length(), 100)).append("\n");
                    totalCount += cnt;
                } else {
                    result.append("  ⬜ ").append(uriStr).append(" (응답 없음)\n");
                }
            } catch (SecurityException se) {
                result.append("  🔒 ").append(uriStr).append(" (권한 없음)\n");
            } catch (Exception e) {
                result.append("  ✗ ").append(uriStr).append(": ").append(e.getMessage()).append("\n");
            }
        }

        result.append("\n");

        // ── 알림 접근 권한 상태 ───────────────────────────────────────────────
        boolean notifEnabled = isNotificationListenerEnabled();
        result.append("🔔 알림 접근: " + (notifEnabled ? "✅ 허용 — 채팅+ 알림 감지 활성" : "⚠ 미허용 — 아래 권한 상태 칸을 눌러 설정하세요") + "\n");

        result.append("\n");

        // ── 안내 ──────────────────────────────────────────────────────────────
        result.append("ℹ 참고:\n");
        result.append("• [type=N] 표시 = 삼성 채팅+ RCS 비표준 type 값\n");
        result.append("• 삼성 전용 URI 접근 성공 시 추가 채널로 RCS 읽기 가능\n");
        result.append("• Google Messages RCS는 자체 DB → 이 앱으로 읽기 불가\n");

        tvLog.setText(totalCount > 0 ? result.toString() : result.append("\n수신 메시지를 찾지 못했습니다.").toString());
        setStatus(totalCount > 0
            ? "📩 조회 완료 — SMS/RCS " + totalCount + "건"
            : "📩 조회 완료 — 메시지 없음", "#E8F5E9");

        // prefs에도 저장 (BroadcastReceiver와 공유)
        if (totalCount > 0) {
            prefs.edit().putString("recent_log", result.toString()).apply();
        }
    }

    private String safeCol(Cursor c, String col) {
        try { int i = c.getColumnIndex(col); return i >= 0 && !c.isNull(i) ? c.getString(i) : ""; }
        catch (Exception e) { return ""; }
    }

    private long safeLong(Cursor c, String col) {
        try { int i = c.getColumnIndex(col); return i >= 0 ? c.getLong(i) : 0; }
        catch (Exception e) { return 0; }
    }

    // -----------------------------------------------------------------------

    private void sendTestWebhook() {
        String url    = etWebhookUrl.getText().toString().trim();
        String secret = etSecret.getText().toString().trim();
        if (url.isEmpty()) { Toast.makeText(this, "Webhook URL을 입력하세요", Toast.LENGTH_SHORT).show(); return; }
        setStatus("테스트 전송 중...", "#FFF9C4");
        executor.execute(() -> {
            try {
                long now = System.currentTimeMillis();
                String payload = "{\"from\":\"010-0000-0000\","
                               + "\"body\":\"[VerifyMe 테스트] SMS/RCS 수신기 정상 작동 중\","
                               + "\"receivedAt\":" + now + "}";
                String sig = hmacSha256(secret, payload);

                URL urlObj = new URL(url);
                HttpURLConnection conn = (HttpURLConnection) urlObj.openConnection();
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
                mainHandler.post(() -> setStatus("테스트 완료 — HTTP " + code, code < 400 ? "#E8F5E9" : "#FFEBEE"));
            } catch (Exception e) {
                mainHandler.post(() -> setStatus("전송 실패: " + e.getMessage(), "#FFEBEE"));
            }
        });
    }

    private void setPermStatus(String msg, String bg) {
        tvPermStatus.setText(msg);
        try { tvPermStatus.setBackgroundColor(android.graphics.Color.parseColor(bg)); } catch (Exception ignored) {}
    }

    private void setStatus(String msg, String bg) {
        tvStatus.setText(msg);
        try { tvStatus.setBackgroundColor(android.graphics.Color.parseColor(bg)); } catch (Exception ignored) {}
    }

    @Override
    public void onRequestPermissionsResult(int requestCode, String[] permissions, int[] results) {
        if (requestCode == SMS_PERM_CODE) updatePermissionStatus();
    }

    private String hmacSha256(String secret, String data) {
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
}
