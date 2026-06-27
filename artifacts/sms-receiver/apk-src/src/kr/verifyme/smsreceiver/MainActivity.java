package kr.verifyme.smsreceiver;

import android.Manifest;
import android.app.Activity;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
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
    private static final String PREFS = "sms_receiver_prefs";

    private EditText etWebhookUrl, etSecret;
    private TextView tvStatus, tvLog;
    private SharedPreferences prefs;
    private final ExecutorService executor = Executors.newSingleThreadExecutor();
    private final Handler mainHandler = new Handler(Looper.getMainLooper());

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        setContentView(R.layout.activity_main);

        prefs = getSharedPreferences(PREFS, MODE_PRIVATE);
        etWebhookUrl = findViewById(R.id.etWebhookUrl);
        etSecret = findViewById(R.id.etSecret);
        tvStatus = findViewById(R.id.tvStatus);
        tvLog = findViewById(R.id.tvLog);

        // 저장된 값 불러오기
        etWebhookUrl.setText(prefs.getString("webhook_url", ""));
        etSecret.setText(prefs.getString("webhook_secret", ""));

        Button btnSave = findViewById(R.id.btnSave);
        btnSave.setOnClickListener(v -> saveSettings());

        Button btnTest = findViewById(R.id.btnTest);
        btnTest.setOnClickListener(v -> sendTestWebhook());

        requestSmsPermission();
        refreshLog();
    }

    @Override
    protected void onResume() {
        super.onResume();
        refreshLog();
    }

    private void refreshLog() {
        String log = prefs.getString("recent_log", "(없음)");
        if (log.isEmpty()) log = "(없음)";
        tvLog.setText(log);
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

    private void requestSmsPermission() {
        if (checkSelfPermission(Manifest.permission.RECEIVE_SMS) != PackageManager.PERMISSION_GRANTED) {
            requestPermissions(new String[]{
                Manifest.permission.RECEIVE_SMS,
                Manifest.permission.READ_SMS
            }, SMS_PERM_CODE);
        } else {
            setStatus("SMS 권한 허용됨 — 수신 대기 중", "#E8F5E9");
        }
    }

    @Override
    public void onRequestPermissionsResult(int requestCode, String[] permissions, int[] results) {
        if (requestCode == SMS_PERM_CODE) {
            boolean granted = results.length > 0 && results[0] == PackageManager.PERMISSION_GRANTED;
            setStatus(granted ? "SMS 권한 허용됨 — 수신 대기 중" : "⚠ SMS 권한 없음 — 수신 불가", granted ? "#E8F5E9" : "#FFEBEE");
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
