package kr.verifyme.smsreceiver;

import android.Manifest;
import android.app.Activity;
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

    private static final String DEFAULT_WEBHOOK_URL = "__WEBHOOK_URL__";
    private static final String DEFAULT_WEBHOOK_SECRET = "__WEBHOOK_SECRET__";

    private EditText etWebhookUrl, etSecret;
    private TextView tvPermStatus, tvStatus, tvLog;
    private SharedPreferences prefs;
    private final ExecutorService executor = Executors.newSingleThreadExecutor();
    private final Handler mainHandler = new Handler(Looper.getMainLooper());

    private final Runnable logRefresher = new Runnable() {
        @Override
        public void run() {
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
        etSecret = findViewById(R.id.etSecret);
        tvStatus = findViewById(R.id.tvStatus);
        tvLog = findViewById(R.id.tvLog);

        etWebhookUrl.setText(prefs.getString("webhook_url", DEFAULT_WEBHOOK_URL));
        etSecret.setText(prefs.getString("webhook_secret", DEFAULT_WEBHOOK_SECRET));

        findViewById(R.id.btnSave).setOnClickListener(v -> saveSettings());
        findViewById(R.id.btnTest).setOnClickListener(v -> sendTestWebhook());
        findViewById(R.id.btnReadSms).setOnClickListener(v -> readSmsFromInbox());
    }

    @Override
    protected void onResume() {
        super.onResume();
        // 항상 최신 권한 상태를 재확인 (설정 앱에서 권한을 바꾸고 돌아올 때도 반영)
        updatePermissionStatus();
        mainHandler.post(logRefresher);
    }

    @Override
    protected void onPause() {
        super.onPause();
        mainHandler.removeCallbacks(logRefresher);
    }

    /** 현재 권한 상태를 tvPermStatus에 표시 */
    private void updatePermissionStatus() {
        boolean hasReceive = checkSelfPermission(Manifest.permission.RECEIVE_SMS)
                             == PackageManager.PERMISSION_GRANTED;
        boolean hasRead    = checkSelfPermission(Manifest.permission.READ_SMS)
                             == PackageManager.PERMISSION_GRANTED;

        if (hasReceive && hasRead) {
            setPermStatus("✅ SMS 권한 허용됨 — 수신 대기 중", "#E8F5E9");
        } else {
            List<String> missing = new ArrayList<>();
            if (!hasReceive) missing.add("RECEIVE_SMS");
            if (!hasRead)    missing.add("READ_SMS");
            String msg = "⚠ SMS 권한 없음 — 수신 불가\n"
                       + "누락된 권한: " + String.join(", ", missing) + "\n"
                       + "→ 아래 버튼을 눌러 권한을 허용하세요";
            setPermStatus(msg, "#FFEBEE");
            // 런타임 권한 요청
            requestPermissions(missing.toArray(new String[0]), SMS_PERM_CODE);
        }
    }

    private void refreshLog() {
        String log = prefs.getString("recent_log", "");
        tvLog.setText(log.isEmpty() ? "(수신된 SMS 없음)" : log);

        String delivery = prefs.getString("last_delivery", "");
        if (!delivery.isEmpty()) {
            boolean ok = delivery.contains("\u2713");
            setStatus(delivery, ok ? "#E8F5E9" : "#FFEBEE");
        }
    }

    private void saveSettings() {
        String url = etWebhookUrl.getText().toString().trim();
        String secret = etSecret.getText().toString().trim();
        prefs.edit()
            .putString("webhook_url", url)
            .putString("webhook_secret", secret)
            .apply();
        Toast.makeText(this, "저장되었습니다", Toast.LENGTH_SHORT).show();
        setStatus("설정 저장됨 — SMS 수신 대기 중", "#E8F5E9");
    }

    /**
     * 받은편지함에서 최근 SMS를 직접 읽어 로그에 표시한다.
     * 권한이 없거나 조회 실패 시 부족한 권한을 구체적으로 안내한다.
     */
    private void readSmsFromInbox() {
        // 1) 권한 진단
        boolean hasRead    = checkSelfPermission(Manifest.permission.READ_SMS)
                             == PackageManager.PERMISSION_GRANTED;
        boolean hasReceive = checkSelfPermission(Manifest.permission.RECEIVE_SMS)
                             == PackageManager.PERMISSION_GRANTED;

        if (!hasRead || !hasReceive) {
            StringBuilder msg = new StringBuilder("📵 문자 읽어오기 실패 — 권한 부족\n\n");
            if (!hasReceive) msg.append("• RECEIVE_SMS 권한 없음 → SMS 수신 자체가 차단됨\n");
            if (!hasRead)    msg.append("• READ_SMS 권한 없음 → 받은편지함 조회 불가\n");
            msg.append("\n해결 방법:\n"
                + "1. 스마트폰 설정 → 앱 → SMS수신기\n"
                + "2. 권한 → SMS → 허용\n"
                + "3. 앱으로 돌아오면 권한이 자동으로 반영됩니다");
            tvLog.setText(msg.toString());
            setPermStatus("⚠ SMS 권한 없음 — 수신 불가\n권한 부족 항목: "
                + (!hasReceive ? "RECEIVE_SMS " : "")
                + (!hasRead ? "READ_SMS" : ""), "#FFEBEE");
            // 다시 요청
            List<String> needed = new ArrayList<>();
            if (!hasReceive) needed.add(Manifest.permission.RECEIVE_SMS);
            if (!hasRead)    needed.add(Manifest.permission.READ_SMS);
            requestPermissions(needed.toArray(new String[0]), SMS_PERM_CODE);
            return;
        }

        // 2) ContentResolver로 받은편지함 최근 20건 조회
        try {
            Uri uri = Telephony.Sms.Inbox.CONTENT_URI;
            String[] projection = {
                Telephony.Sms.ADDRESS,
                Telephony.Sms.BODY,
                Telephony.Sms.DATE
            };
            Cursor cursor = getContentResolver().query(
                uri, projection, null, null,
                Telephony.Sms.DATE + " DESC LIMIT 20"
            );

            if (cursor == null) {
                tvLog.setText("⚠ 받은편지함 조회 실패 (ContentResolver가 null 반환)\n"
                    + "일부 제조사(Samsung 등)는 기본 SMS 앱이 아닌 경우 조회를 막을 수 있습니다.");
                return;
            }

            if (cursor.getCount() == 0) {
                cursor.close();
                tvLog.setText("받은편지함에 SMS 없음\n(문자가 도착하면 여기 표시됩니다)");
                return;
            }

            SimpleDateFormat sdf = new SimpleDateFormat("MM-dd HH:mm:ss", Locale.KOREA);
            StringBuilder sb = new StringBuilder("[받은편지함 최근 " + cursor.getCount() + "건]\n\n");
            while (cursor.moveToNext()) {
                String addr = cursor.getString(cursor.getColumnIndexOrThrow(Telephony.Sms.ADDRESS));
                String body = cursor.getString(cursor.getColumnIndexOrThrow(Telephony.Sms.BODY));
                long date  = cursor.getLong(cursor.getColumnIndexOrThrow(Telephony.Sms.DATE));
                sb.append("[").append(sdf.format(new Date(date))).append("] ")
                  .append(addr).append(": ")
                  .append(body.length() > 80 ? body.substring(0, 80) + "…" : body)
                  .append("\n");
            }
            cursor.close();

            tvLog.setText(sb.toString());
            // 조회 성공했으면 prefs에도 저장해 BroadcastReceiver와 공유
            prefs.edit().putString("recent_log", sb.toString()).apply();
            setStatus("📩 받은편지함 조회 성공 (" + cursor.getCount() + "건)", "#E8F5E9");

        } catch (SecurityException se) {
            tvLog.setText("🔒 보안 예외 — READ_SMS 권한이 런타임에 거부됨\n\n"
                + "설정 → 앱 → SMS수신기 → 권한 → SMS → 허용 후 다시 시도하세요.\n\n"
                + "오류: " + se.getMessage());
            setPermStatus("⚠ READ_SMS 권한 거부 (SecurityException)", "#FFEBEE");
        } catch (Exception e) {
            tvLog.setText("❌ 받은편지함 조회 오류: " + e.getMessage());
        }
    }

    private void sendTestWebhook() {
        String url = etWebhookUrl.getText().toString().trim();
        String secret = etSecret.getText().toString().trim();
        if (url.isEmpty()) {
            Toast.makeText(this, "Webhook URL을 입력하세요", Toast.LENGTH_SHORT).show();
            return;
        }
        setStatus("테스트 전송 중...", "#FFF9C4");
        executor.execute(() -> {
            try {
                long now = System.currentTimeMillis();
                String payload = "{\"from\":\"010-0000-0000\",\"body\":\"[VerifyMe 테스트] SMS 수신기 정상 작동 중\",\"receivedAt\":" + now + "}";
                String sig = hmacSha256(secret, payload);

                URL urlObj = new URL(url);
                HttpURLConnection conn = (HttpURLConnection) urlObj.openConnection();
                conn.setRequestMethod("POST");
                conn.setRequestProperty("Content-Type", "application/json; charset=utf-8");
                conn.setRequestProperty("X-Signature", "sha256=" + sig);
                conn.setRequestProperty("User-Agent", "VerifyMe-SmsReceiver/1.0");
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

    private void setPermStatus(String msg, String bgColor) {
        tvPermStatus.setText(msg);
        try { tvPermStatus.setBackgroundColor(android.graphics.Color.parseColor(bgColor)); }
        catch (Exception ignored) {}
    }

    private void setStatus(String msg, String bgColor) {
        tvStatus.setText(msg);
        try { tvStatus.setBackgroundColor(android.graphics.Color.parseColor(bgColor)); }
        catch (Exception ignored) {}
    }

    @Override
    public void onRequestPermissionsResult(int requestCode, String[] permissions, int[] results) {
        if (requestCode == SMS_PERM_CODE) {
            // 결과와 무관하게 최신 상태를 다시 확인해 표시
            updatePermissionStatus();
        }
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
