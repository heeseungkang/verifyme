package kr.verifyme.rcssender

import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Bundle
import android.os.PowerManager
import android.provider.Settings
import android.util.Log
import android.view.inputmethod.InputMethodManager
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
    private lateinit var tvKeyboardStatus: TextView
    private lateinit var tvDeviceId: TextView
    private lateinit var tvSentCount: TextView
    private lateinit var btnToggleService: Button
    private lateinit var btnSettings: Button
    private lateinit var btnA11y: Button
    private lateinit var btnKeyboardSettings: Button
    private lateinit var btnKeyboardPicker: Button
    private lateinit var btnHistory: Button
    private lateinit var btnIgnoreBattery: Button

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        setContentView(R.layout.activity_main)

        tvStatus        = findViewById(R.id.tvServiceStatus)
        tvA11yStatus    = findViewById(R.id.tvA11yStatus)
        tvKeyboardStatus = findViewById(R.id.tvKeyboardStatus)
        tvDeviceId      = findViewById(R.id.tvDeviceId)
        tvSentCount     = findViewById(R.id.tvSentCount)
        btnToggleService = findViewById(R.id.btnToggleService)
        btnSettings     = findViewById(R.id.btnSettings)
        btnA11y         = findViewById(R.id.btnEnableA11y)
        btnKeyboardSettings = findViewById(R.id.btnKeyboardSettings)
        btnKeyboardPicker = findViewById(R.id.btnKeyboardPicker)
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
        btnKeyboardSettings.setOnClickListener {
            // 키보드 활성화 표준 설정 화면 (모든 설치된 IME가 토글로 표시됨)
            try {
                startActivity(Intent(Settings.ACTION_INPUT_METHOD_SETTINGS))
            } catch (e: Exception) {
                Toast.makeText(this, "키보드 설정 화면을 열 수 없습니다: ${e.message}", Toast.LENGTH_LONG).show()
            }
        }
        btnKeyboardPicker.setOnClickListener {
            // 현재 키보드 선택 다이얼로그 (활성화된 IME 중 선택)
            val imm = getSystemService(Context.INPUT_METHOD_SERVICE) as InputMethodManager
            imm.showInputMethodPicker()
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

    /**
     * 시스템 IME 등록 상태 진단.
     * - inputMethodList: 시스템이 인식한 모든 설치된 키보드
     * - enabledInputMethodList: 사용자가 활성화(토글 ON)한 키보드
     */
    private fun keyboardStatusText(): String {
        return try {
            val imm = getSystemService(Context.INPUT_METHOD_SERVICE) as InputMethodManager
            val installed = imm.inputMethodList.any { it.packageName == packageName }
            val enabled = imm.enabledInputMethodList.any { it.packageName == packageName }
            when {
                enabled   -> "✅ 키보드 활성화됨 (전환 가능)"
                installed -> "🟡 키보드 인식됨 — 아래 [키보드 활성화 설정]에서 토글 ON 필요"
                else      -> "❌ 키보드 미등록 — 앱 삭제 후 재설치 + 재부팅 필요"
            }
        } catch (e: Exception) {
            "⚠️ 키보드 상태 확인 실패: ${e.message}"
        }
    }

    private suspend fun updateUi(db: AppDatabase, sdf: SimpleDateFormat) {
        val isRunning  = RcsPollingService.isRunning()
        val a11yEnabled = RcsSendAccessibilityService.instance != null
        val since = Calendar.getInstance().apply { set(Calendar.HOUR_OF_DAY, 0); set(Calendar.MINUTE, 0); set(Calendar.SECOND, 0) }.time
        val sentToday = db.sendJobDao().countSentSince(since)
        val kbStatus = keyboardStatusText()

        runOnUiThread {
            tvStatus.text      = if (isRunning) "🟢 실행 중" else "🔴 중지됨"
            tvA11yStatus.text  = if (a11yEnabled) "✅ 접근성 서비스 활성" else "⚠️ 접근성 서비스 비활성"
            tvKeyboardStatus.text = kbStatus
            tvSentCount.text   = "오늘 발송: ${sentToday}건"
            btnToggleService.text = if (isRunning) "서비스 중지" else "서비스 시작"
        }
    }
}
