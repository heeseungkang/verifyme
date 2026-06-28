package kr.verifyme.smsreceiver;

import android.Manifest;
import android.app.Activity;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.database.Cursor;
import android.net.Uri;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.provider.Telephony;
import android.widget.Button;
import android.widget.EditText;
import android.widget.TextView;
import android.widget.Toast;

import java.io.OutputStream;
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

        findViewById(R.id.btnSave).setOnClickListener(v -> saveSettings());
        findViewById(R.id.btnTest).setOnClickListener(v -> sendTestWebhook());
        findViewById(R.id.btnReadSms).setOnClickListener(v -> readSmsFromInbox());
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

    /** 권한 상태 확인 및 SmsObserverService 시작 */
    private void updatePermissionStatus() {
        boolean hasReceive = checkSelfPermission(Manifest.permission.RECEIVE_SMS) == PackageManager.PERMISSION_GRANTED;
        boolean hasRead    = checkSelfPermission(Manifest.permission.READ_SMS)     == PackageManager.PERMISSION_GRANTED;

        if (hasReceive && hasRead) {
            setPermStatus("✅ SMS 권한 허용됨 — 수신 대기 중 (RCS 포함)", "#E8F5E9");
            // ContentObserver 서비스 시작 (이미 실행 중이면 무시)
            try {
                startService(new Intent(this, SmsObserverService.class));
            } catch (Exception ignored) {}
        } else {
            List<String> missing = new ArrayList<>();
            if (!hasReceive) missing.add("RECEIVE_SMS");
            if (!hasRead)    missing.add("READ_SMS");
            String msg = "⚠ SMS 권한 없음 — 수신 불가\n"
                       + "누락된 권한: " + String.join(", ", missing) + "\n"
                       + "→ 아래 버튼을 눌러 권한을 허용하세요";
            setPermStatus(msg, "#FFEBEE");
            requestPermissions(missing.toArray(new String[0]), SMS_PERM_CODE);
        }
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
            List<String> needed = new ArrayList<>();
            if (!hasReceive) needed.add(Manifest.permission.RECEIVE_SMS);
            if (!hasRead)    needed.add(Manifest.permission.READ_SMS);
            requestPermissions(needed.toArray(new String[0]), SMS_PERM_CODE);
            return;
        }

        StringBuilder result = new StringBuilder();
        int totalCount = 0;

        // ── 방법 1: content://sms (표준 SMS + 채팅+ RCS) ─────────────────────
        try {
            Cursor c = getContentResolver().query(
                Uri.parse("content://sms"),
                new String[]{ "address", "body", "date", "type" },
                "type = 1",   // 1 = INBOX
                null,
                "date DESC"
            );
            if (c != null) {
                int smsCnt = 0;
                SimpleDateFormat sdf = new SimpleDateFormat("MM-dd HH:mm:ss", Locale.KOREA);
                StringBuilder section = new StringBuilder();
                while (c.moveToNext() && smsCnt < 20) {
                    String addr = safeCol(c, "address");
                    String body = safeCol(c, "body");
                    long   date = safeLong(c, "date");
                    section.append("[").append(sdf.format(new Date(date))).append("] ")
                           .append(addr).append(": ")
                           .append(body.length() > 80 ? body.substring(0, 80) + "…" : body)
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

        // ── 방법 2: content://mms-sms/conversations (MMS + 일부 RCS) ─────────
        try {
            Uri convUri = Uri.parse("content://mms-sms/conversations");
            Cursor c = getContentResolver().query(
                convUri,
                null, null, null,
                "date DESC"
            );
            if (c != null && c.getCount() > 0) {
                result.append("💬 [MMS/RCS — content://mms-sms] ")
                      .append(Math.min(c.getCount(), 5)).append("개 대화 스레드 존재\n");
                result.append("  → 이 방식은 개별 메시지가 아닌 스레드 요약만 제공합니다.\n");
                c.close();
            } else {
                result.append("💬 [content://mms-sms] 대화 없음\n");
                if (c != null) c.close();
            }
        } catch (Exception e) {
            result.append("💬 [content://mms-sms] 조회 불가: ").append(e.getMessage()).append("\n");
        }

        result.append("\n");

        // ── RCS 안내 ──────────────────────────────────────────────────────────
        result.append("ℹ RCS 참고:\n");
        result.append("• 삼성 메시지·통신사 채팅+: content://sms에 기록 → 위 결과에 포함\n");
        result.append("• Google Messages RCS: 자체 DB 사용 → 이 앱으로 읽기 불가\n");
        result.append("• ContentObserver(백그라운드)는 삼성/채팅+ RCS 실시간 감지 가능\n");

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
