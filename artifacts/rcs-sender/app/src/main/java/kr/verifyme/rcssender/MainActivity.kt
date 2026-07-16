package kr.verifyme.rcssender

import android.Manifest
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.PowerManager
import android.provider.Settings
import android.util.Log
import android.view.inputmethod.InputMethodManager
import android.widget.*
import androidx.activity.result.contract.ActivityResultContracts
import androidx.appcompat.app.AppCompatActivity
import androidx.core.content.ContextCompat
import androidx.lifecycle.lifecycleScope
import kotlinx.coroutines.delay
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kr.verifyme.rcssender.data.AppDatabase
import kr.verifyme.rcssender.service.RcsSendAccessibilityService
import kr.verifyme.rcssender.service.RcsPollingService
import kr.verifyme.rcssender.util.DeviceAuth
import kr.verifyme.rcssender.util.PollLogger
import java.text.SimpleDateFormat
import java.util.*

class MainActivity : AppCompatActivity() {

    private lateinit var tvStatus: TextView
    private lateinit var tvA11yStatus: TextView
    private lateinit var tvKeyboardStatus: TextView
    private lateinit var tvDeviceId: TextView
    private lateinit var tvSentCount: TextView
    private lateinit var tvNotifStatus: TextView
    private lateinit var tvPollLog: TextView
    private lateinit var scrollLog: android.widget.ScrollView
    private lateinit var btnToggleService: Button
    private lateinit var btnSettings: Button
    private lateinit var btnA11y: Button
    private lateinit var btnKeyboardSettings: Button
    private lateinit var btnHistory: Button
    private lateinit var btnIgnoreBattery: Button
    private lateinit var btnNotifSettings: Button
    private lateinit var btnClearLog: Button

    private val requestNotifPermission = registerForActivityResult(
        ActivityResultContracts.RequestPermission()
    ) { granted ->
        if (granted) {
            Toast.makeText(this, "알림 권한 허용됨 — 이제 서비스를 시작할 수 있습니다", Toast.LENGTH_SHORT).show()
        } else {
            Toast.makeText(
                this,
                "알림 권한이 필요합니다. 아래 [알림 설정] 버튼으로 직접 활성화해주세요",
                Toast.LENGTH_LONG
            ).show()
        }
        updateNotifStatus()
    }

    private val requestReadSmsPermission = registerForActivityResult(
        ActivityResultContracts.RequestPermission()
    ) { granted ->
        if (granted) {
            Toast.makeText(this, "문자 읽기 권한 허용됨 — 중복 발송 방지·발송 확인이 활성화됩니다", Toast.LENGTH_SHORT).show()
        } else {
            Toast.makeText(
                this,
                "문자 읽기 권한이 없으면 중복 발송 방지와 발송 확인이 제한됩니다",
                Toast.LENGTH_LONG
            ).show()
        }
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        setContentView(R.layout.activity_main)

        tvStatus         = findViewById(R.id.tvServiceStatus)
        tvA11yStatus     = findViewById(R.id.tvA11yStatus)
        tvKeyboardStatus = findViewById(R.id.tvKeyboardStatus)
        tvDeviceId       = findViewById(R.id.tvDeviceId)
        tvSentCount      = findViewById(R.id.tvSentCount)
        tvNotifStatus    = findViewById(R.id.tvNotifStatus)
        tvPollLog        = findViewById(R.id.tvPollLog)
        scrollLog        = findViewById(R.id.scrollLog)
        btnToggleService  = findViewById(R.id.btnToggleService)
        btnSettings       = findViewById(R.id.btnSettings)
        btnA11y           = findViewById(R.id.btnEnableA11y)
        btnKeyboardSettings = findViewById(R.id.btnKeyboardSettings)
        btnHistory        = findViewById(R.id.btnHistory)
        btnIgnoreBattery  = findViewById(R.id.btnIgnoreBattery)
        btnNotifSettings  = findViewById(R.id.btnNotifSettings)
        btnClearLog       = findViewById(R.id.btnClearLog)

        btnClearLog.setOnClickListener {
            PollLogger.clear()
            tvPollLog.text = "(로그 지움)"
        }

        requestBatteryOptimizationExemption()
        requestNotificationPermissionIfNeeded()
        requestReadSmsPermissionIfNeeded()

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
            try {
                startActivity(Intent(Settings.ACTION_INPUT_METHOD_SETTINGS))
            } catch (e: Exception) {
                Toast.makeText(this, "키보드 설정을 열 수 없습니다: ${e.message}", Toast.LENGTH_LONG).show()
            }
        }
        btnIgnoreBattery.setOnClickListener {
            startActivity(
                Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS).apply {
                    data = Uri.parse("package:$packageName")
                }
            )
        }
        btnNotifSettings.setOnClickListener {
            openNotificationSettings()
        }

        btnToggleService.setOnClickListener {
            if (RcsPollingService.isRunning()) {
                stopService(Intent(this, RcsPollingService::class.java))
            } else {
                if (!DeviceAuth.isConfigured(this)) {
                    Toast.makeText(
                        this,
                        "먼저 [설정]에서 Dotname ID 또는 기기 ID+시크릿을 입력하세요",
                        Toast.LENGTH_LONG
                    ).show()
                    return@setOnClickListener
                }

                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU &&
                    ContextCompat.checkSelfPermission(this, Manifest.permission.POST_NOTIFICATIONS)
                    != PackageManager.PERMISSION_GRANTED
                ) {
                    Toast.makeText(this, "알림 권한이 없어 서비스를 시작할 수 없습니다. 알림 권한을 먼저 허용해주세요", Toast.LENGTH_LONG).show()
                    requestNotifPermission.launch(Manifest.permission.POST_NOTIFICATIONS)
                    return@setOnClickListener
                }

                startForegroundService(Intent(this, RcsPollingService::class.java))
            }
        }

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
        updateSourceStatus()
        updateNotifStatus()
    }

    private fun requestNotificationPermissionIfNeeded() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            if (ContextCompat.checkSelfPermission(this, Manifest.permission.POST_NOTIFICATIONS)
                != PackageManager.PERMISSION_GRANTED
            ) {
                requestNotifPermission.launch(Manifest.permission.POST_NOTIFICATIONS)
            }
        }
    }

    /** READ_SMS 권한 요청 — 1회만 (거부 시 재요청 루프 방지) */
    private fun requestReadSmsPermissionIfNeeded() {
        if (ContextCompat.checkSelfPermission(this, Manifest.permission.READ_SMS)
            == PackageManager.PERMISSION_GRANTED
        ) return
        val prefs = getSharedPreferences("perm_prefs", MODE_PRIVATE)
        if (prefs.getBoolean("asked_read_sms", false)) return
        prefs.edit().putBoolean("asked_read_sms", true).apply()
        requestReadSmsPermission.launch(Manifest.permission.READ_SMS)
    }

    private fun openNotificationSettings() {
        try {
            val intent = Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS).apply {
                putExtra(Settings.EXTRA_APP_PACKAGE, packageName)
            }
            startActivity(intent)
        } catch (e: Exception) {
            try {
                startActivity(Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS).apply {
                    data = Uri.parse("package:$packageName")
                })
            } catch (e2: Exception) {
                Log.w("MainActivity", "알림 설정 화면 열기 실패: ${e2.message}")
            }
        }
    }

    private fun isNotificationGranted(): Boolean {
        return if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            ContextCompat.checkSelfPermission(this, Manifest.permission.POST_NOTIFICATIONS) ==
                PackageManager.PERMISSION_GRANTED
        } else true
    }

    private fun updateNotifStatus() {
        val granted = isNotificationGranted()
        tvNotifStatus.text = if (granted) "✅ 알림 권한 허용됨" else "❌ 알림 권한 없음 — [알림 설정] 버튼 클릭"
        tvNotifStatus.setTextColor(
            if (granted) 0xFF2E7D32.toInt() else 0xFFC62828.toInt()
        )
    }

    private fun updateSourceStatus() {
        val parts = mutableListOf<String>()
        val dotnameId = DeviceAuth.getDotnameId(this)
        val deviceId  = DeviceAuth.getDeviceId(this)

        if (dotnameId.isNotBlank()) parts.add("dotname=$dotnameId")
        if (deviceId.isNotBlank())  parts.add("webhook 기기=$deviceId")

        tvDeviceId.text = if (parts.isEmpty()) "(미설정)" else parts.joinToString("\n")
    }

    private fun requestBatteryOptimizationExemption() {
        val pm = getSystemService(PowerManager::class.java)
        if (pm.isIgnoringBatteryOptimizations(packageName)) return
        try {
            startActivity(
                Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS).apply {
                    data = Uri.parse("package:$packageName")
                }
            )
        } catch (e: Exception) {
            Log.w("MainActivity", "Cannot request battery opt exemption: ${e.message}")
        }
    }

    private fun keyboardStatusText(): String {
        return try {
            val imm = getSystemService(Context.INPUT_METHOD_SERVICE) as InputMethodManager
            val installed = imm.inputMethodList.any { it.packageName == packageName }
            val enabled   = imm.enabledInputMethodList.any { it.packageName == packageName }
            when {
                enabled   -> "✅ 키보드 활성화됨"
                installed -> "🟡 키보드 인식됨 — [키보드 활성화 설정]에서 토글 ON"
                else      -> "❌ 키보드 미등록 — 앱 재설치 후 재부팅"
            }
        } catch (e: Exception) {
            "⚠️ 키보드 상태 확인 실패"
        }
    }

    private suspend fun updateUi(db: AppDatabase, @Suppress("UNUSED_PARAMETER") sdf: SimpleDateFormat) {
        val isRunning   = RcsPollingService.isRunning()
        val a11yEnabled = RcsSendAccessibilityService.instance != null
        val since = Calendar.getInstance().apply {
            set(Calendar.HOUR_OF_DAY, 0); set(Calendar.MINUTE, 0); set(Calendar.SECOND, 0)
        }.time
        val sentToday   = db.sendJobDao().countSentSince(since)
        val failedToday = db.sendJobDao().countFailedSince(since)
        val kbStatus  = keyboardStatusText()
        val logText   = PollLogger.getLog()

        runOnUiThread {
            tvStatus.text         = if (isRunning) "🟢 실행 중" else "🔴 중지됨"
            tvA11yStatus.text = if (a11yEnabled) "✅ 접근성 서비스 활성" else "❌ 접근성 서비스 비활성 — 발송 불가"
            tvA11yStatus.setTextColor(if (a11yEnabled) 0xFF2E7D32.toInt() else 0xFFC62828.toInt())
            tvKeyboardStatus.text = kbStatus
            tvSentCount.text      = "오늘 성공: ${sentToday}건 / 실패: ${failedToday}건"
            btnToggleService.text = if (isRunning) "서비스 중지" else "서비스 시작"
            updateSourceStatus()
            updateNotifStatus()

            // 로그 텍스트 갱신 — 내용이 바뀐 경우에만 업데이트하여 스크롤 유지
            if (tvPollLog.text.toString() != logText) {
                tvPollLog.text = logText
                // 최신(맨 위) 항목이 보이도록 스크롤 최상단 유지
                scrollLog.scrollTo(0, 0)
            }
        }
    }
}
