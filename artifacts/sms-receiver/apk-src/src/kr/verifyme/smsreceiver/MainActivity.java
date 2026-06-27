package kr.verifyme.smsreceiver;

import android.Manifest;
import android.app.Activity;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.widget.Button;
import android.widget.EditText;
import android.widget.TextView;
import android.widget.Toast;

import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import javax.crypto.Mac;
import javax.crypto.spec.SecretKeySpec;

public class MainActivity extends Activity {
    private static final int SMS_PERM_CODE = 100;
    private static final int NOTIF_PERM_CODE = 101;
    private static final String PREFS = "sms_receiver_prefs";
    private static final long LOG_REFRESH_INTERVAL_MS = 2000;

    /** 기본 webhook 설정 — 빌드 시 URL/secret이 주입된다. */
    private static final String DEFAULT_WEBHOOK_URL = "__WEBHOOK_URL__";
    private static final String DEFAULT_WEBHOOK_SECRET = "__WEBHOOK_SECRET__";

    private EditText etWebhookUrl, etSecret;
    private TextView tvStatus, tvLog;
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

        // 최초 실행 시 기본 webhook 설정을 prefs에 자동 저장한다.
        // 사용자가 "저장" 버튼을 누르지 않아도 BroadcastReceiver가 URL/secret을
        // 즉시 읽을 수 있어, 설정 누락으로 SMS가 조용히 버려지는 문제를 막는다.
        if (prefs.getString("webhook_url", "").isEmpty()) {
            prefs.edit()
                .putString("webhook_url", DEFAULT_WEBHOOK_URL)
                .putString("webhook_secret", DEFAULT_WEBHOOK_SECRET)
                .apply();
        }

        etWebhookUrl = findViewById(R.id.etWebhookUrl);
        etSecret = findViewById(R.id.etSecret);
        tvStatus = findViewById(R.id.tvStatus);
        tvLog = findViewById(R.id.tvLog);

        etWebhookUrl.setText(prefs.getString("webhook_url", DEFAULT_WEBHOOK_URL));
        etSecret.setText(prefs.getString("webhook_secret", DEFAULT_WEBHOOK_SECRET));

        Button btnSave = findViewById(R.id.btnSave);
        btnSave.setOnClickListener(v -> saveSettings());

        Button btnTest = findViewById(R.id.btnTest);
        btnTest.setOnClickListener(v -> sendTestWebhook());

        requestPermissions();
        startForegroundService();
    }

    @Override
    protected void onResume() {
        super.onResume();
        mainHandler.post(logRefresher);
    }

    @Override
    protected void onPause() {
        super.onPause();
        mainHandler.removeCallbacks(logRefresher);
    }

    private void refreshLog() {
        String log = prefs.getString("recent_log", "");
        tvLog.setText(log.isEmpty() ? "(수신된 SMS 없음)" : log);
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

    private void startForegroundService() {
        Intent intent = new Intent(this, SmsForwarderService.class);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            startForegroundService(intent);
        } else {
            startService(intent);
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

    private void setStatus(String msg, String bgColor) {
        tvStatus.setText(msg);
        try {
            tvStatus.setBackgroundColor(android.graphics.Color.parseColor(bgColor));
        } catch (Exception ignored) {}
    }

    private void requestPermissions() {
        java.util.List<String> needed = new java.util.ArrayList<>();
        if (checkSelfPermission(Manifest.permission.RECEIVE_SMS) != PackageManager.PERMISSION_GRANTED) {
            needed.add(Manifest.permission.RECEIVE_SMS);
            needed.add(Manifest.permission.READ_SMS);
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU &&
            checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) {
            needed.add(Manifest.permission.POST_NOTIFICATIONS);
        }
        if (!needed.isEmpty()) {
            requestPermissions(needed.toArray(new String[0]), SMS_PERM_CODE);
        } else {
            setStatus("SMS 권한 허용됨 — 수신 대기 중", "#E8F5E9");
        }
    }

    @Override
    public void onRequestPermissionsResult(int requestCode, String[] permissions, int[] results) {
        if (requestCode == SMS_PERM_CODE) {
            boolean smsGranted = false;
            for (int i = 0; i < permissions.length; i++) {
                if (Manifest.permission.RECEIVE_SMS.equals(permissions[i]) &&
                    results[i] == PackageManager.PERMISSION_GRANTED) {
                    smsGranted = true;
                }
            }
            setStatus(smsGranted ? "SMS 권한 허용됨 — 수신 대기 중" : "⚠ SMS 권한 없음 — 수신 불가",
                      smsGranted ? "#E8F5E9" : "#FFEBEE");
            if (smsGranted) startForegroundService();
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
