package kr.verifyme.rcssender

import android.content.Intent
import android.net.Uri
import android.os.Bundle
import android.os.PowerManager
import android.provider.Settings
import android.util.Log
import android.widget.*
import androidx.appcompat.app.AppCompatActivity
import androidx.lifecycle.lifecycleScope
import kotlinx.coroutines.delay
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kr.verifyme.rcssender.data.AppDatabase
import kr.verifyme.rcssender.service.RcsSendAccessibilityService
import kr.verifyme.rcssender.service.RcsPollingService
import kr.verifyme.rcssender.util.DeviceAuth
import java.text.SimpleDateFormat
import java.util.*

class MainActivity : AppCompatActivity() {

    private lateinit var tvStatus: TextView
    private lateinit var tvA11yStatus: TextView
    private lateinit var tvDeviceId: TextView
    private lateinit var tvSentCount: TextView
    private lateinit var btnToggleService: Button
    private lateinit var btnSettings: Button
    private lateinit var btnA11y: Button
    private lateinit var btnHistory: Button
    private lateinit var btnIgnoreBattery: Button

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        setContentView(R.layout.activity_main)

        tvStatus        = findViewById(R.id.tvServiceStatus)
        tvA11yStatus    = findViewById(R.id.tvA11yStatus)
        tvDeviceId      = findViewById(R.id.tvDeviceId)
        tvSentCount     = findViewById(R.id.tvSentCount)
        btnToggleService = findViewById(R.id.btnToggleService)
        btnSettings     = findViewById(R.id.btnSettings)
        btnA11y         = findViewById(R.id.btnEnableA11y)
        btnHistory      = findViewById(R.id.btnHistory)
        btnIgnoreBattery = findViewById(R.id.btnIgnoreBattery)

        // 첫 실행 시 배터리 최적화 제외 다이얼로그 자동 표시
        requestBatteryOptimizationExemption()

        btnSettings.setOnClickListener {
            startActivity(Intent(this, SettingsActivity::class.java))
        }
        btnHistory.setOnClickListener {
            startActivity(Intent(this, HistoryActivity::class.java))
        }
        btnA11y.setOnClickListener {
            startActivity(Intent(Settings.ACTION_ACCESSIBILITY_SETTINGS))
        }
        btnIgnoreBattery.setOnClickListener {
            val intent = Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS).apply {
                data = Uri.parse("package:$packageName")
            }
            startActivity(intent)
        }
        btnToggleService.setOnClickListener {
            if (RcsPollingService.isRunning()) {
                stopService(Intent(this, RcsPollingService::class.java))
            } else {
                if (!DeviceAuth.isConfigured(this)) {
                    Toast.makeText(this, "먼저 설정에서 Device ID와 Secret을 입력하세요", Toast.LENGTH_LONG).show()
                    return@setOnClickListener
                }
                startForegroundService(Intent(this, RcsPollingService::class.java))
            }
        }

        // 상태 갱신 루프
        lifecycleScope.launch {
            val db = AppDatabase.getInstance(this@MainActivity)
            val sdf = SimpleDateFormat("HH:mm:ss", Locale.KOREA)
            while (isActive) {
                updateUi(db, sdf)
                delay(2_000)
            }
        }
    }

    override fun onResume() {
        super.onResume()
        val deviceId = DeviceAuth.getDeviceId(this)
        tvDeviceId.text = if (deviceId.isNotBlank()) deviceId else "(미설정)"
    }

    /**
     * 배터리 최적화 제외 요청.
     * 아직 제외되지 않은 경우 시스템 다이얼로그를 즉시 표시한다.
     * One UI 8.5 / Android 16에서 삼성의 공격적인 백그라운드 앱 종료를 방지하기 위해 필수.
     */
    private fun requestBatteryOptimizationExemption() {
        val pm = getSystemService(PowerManager::class.java)
        if (pm.isIgnoringBatteryOptimizations(packageName)) {
            Log.i("MainActivity", "Battery optimization already exempted")
            return
        }
        try {
            startActivity(
                Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS).apply {
                    data = Uri.parse("package:$packageName")
                }
            )
            Log.i("MainActivity", "Requested battery optimization exemption")
        } catch (e: Exception) {
            Log.w("MainActivity", "Cannot request battery opt exemption: ${e.message}")
        }
    }

    private suspend fun updateUi(db: AppDatabase, sdf: SimpleDateFormat) {
        val isRunning  = RcsPollingService.isRunning()
        val a11yEnabled = RcsSendAccessibilityService.instance != null
        val since = Calendar.getInstance().apply { set(Calendar.HOUR_OF_DAY, 0); set(Calendar.MINUTE, 0); set(Calendar.SECOND, 0) }.time
        val sentToday = db.sendJobDao().countSentSince(since)

        runOnUiThread {
            tvStatus.text      = if (isRunning) "🟢 실행 중" else "🔴 중지됨"
            tvA11yStatus.text  = if (a11yEnabled) "✅ 접근성 서비스 활성" else "⚠️ 접근성 서비스 비활성"
            tvSentCount.text   = "오늘 발송: ${sentToday}건"
            btnToggleService.text = if (isRunning) "서비스 중지" else "서비스 시작"
        }
    }
}
