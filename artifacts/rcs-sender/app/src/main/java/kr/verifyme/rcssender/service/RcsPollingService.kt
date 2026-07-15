package kr.verifyme.rcssender.service

import android.app.*
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.*
import android.util.Log
import androidx.lifecycle.LifecycleService
import androidx.lifecycle.lifecycleScope
import kotlinx.coroutines.*
import kr.verifyme.rcssender.MainActivity
import kr.verifyme.rcssender.R
import kr.verifyme.rcssender.WakeScreenActivity
import kr.verifyme.rcssender.data.AppDatabase
import kr.verifyme.rcssender.data.SendJobEntity
import kr.verifyme.rcssender.network.ApiClient
import kr.verifyme.rcssender.network.SendJob
import kr.verifyme.rcssender.network.SmsWebSocketClient
import kr.verifyme.rcssender.keyboard.RcsSenderKeyboard
import kr.verifyme.rcssender.util.DeviceAuth
import java.util.Date
import java.util.concurrent.atomic.AtomicBoolean

/**
 * RCS 발송 포그라운드 서비스.
 *
 * - HTTP 폴링(기본 10초, WS 연결 중 30초)으로 서버에서 pending job을 가져온다.
 * - WebSocket 병행 연결로 즉시 push를 수신한다.
 * - job 수신 시 RcsSendAccessibilityService에 발송 요청을 위임한다.
 * - 결과를 서버에 보고하고 로컬 DB에 저장한다.
 */
class RcsPollingService : LifecycleService() {

    companion object {
        private const val TAG = "RcsPolling"
        private const val NOTIF_CHANNEL = "rcs_sender_fg"
        private const val NOTIF_ID = 2001
        const val ACTION_STOP = "kr.verifyme.rcssender.STOP"

        private var running = false
        fun isRunning() = running
    }

    private lateinit var apiClient: ApiClient
    private lateinit var db: AppDatabase
    private var wsClient: SmsWebSocketClient? = null
    private var pollJob: Job? = null

    private val isSending = AtomicBoolean(false)
    private val wsConnected = AtomicBoolean(false)

    private val pollIntervalMs: Long
        get() = if (wsConnected.get()) 30_000L else 10_000L

    override fun onCreate() {
        super.onCreate()
        running = true
        apiClient = ApiClient(this)
        db = AppDatabase.getInstance(this)
        createNotificationChannel()
        startFg()
        startWebSocket()
        startPollLoop()
        Log.i(TAG, "RcsPollingService started")
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        super.onStartCommand(intent, flags, startId)
        if (intent?.action == ACTION_STOP) {
            stopSelf()
            return START_NOT_STICKY
        }
        return START_STICKY
    }

    override fun onDestroy() {
        running = false
        wsClient?.stop()
        pollJob?.cancel()
        Log.i(TAG, "RcsPollingService stopped")
        super.onDestroy()
    }

    // -----------------------------------------------------------------------
    // 포그라운드 서비스
    // -----------------------------------------------------------------------
    private fun startFg() {
        val notif = buildNotification("발송 작업 대기 중")
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
            startForeground(NOTIF_ID, notif, ServiceInfo.FOREGROUND_SERVICE_TYPE_REMOTE_MESSAGING)
        } else {
            startForeground(NOTIF_ID, notif)
        }
    }

    private fun createNotificationChannel() {
        val ch = NotificationChannel(NOTIF_CHANNEL, "RCS 발송 서비스", NotificationManager.IMPORTANCE_LOW)
        ch.description = "서버에서 발송 작업을 받아 삼성 채팅+로 전송합니다"
        ch.setShowBadge(false)
        val nm = getSystemService(NotificationManager::class.java)
        nm.createNotificationChannel(ch)
    }

    private fun buildNotification(text: String): Notification {
        val openApp = Intent(this, MainActivity::class.java)
        val pi = PendingIntent.getActivity(this, 0, openApp, PendingIntent.FLAG_IMMUTABLE)
        return Notification.Builder(this, NOTIF_CHANNEL)
            .setContentTitle("RCS 발송기")
            .setContentText(text)
            .setSmallIcon(android.R.drawable.ic_dialog_email)
            .setContentIntent(pi)
            .setOngoing(true)
            .build()
    }

    private fun updateNotification(text: String) {
        val nm = getSystemService(NotificationManager::class.java)
        nm.notify(NOTIF_ID, buildNotification(text))
    }

    // -----------------------------------------------------------------------
    // WebSocket
    // -----------------------------------------------------------------------
    private fun startWebSocket() {
        if (!DeviceAuth.isConfigured(this)) return
        wsClient = SmsWebSocketClient(
            ctx = this,
            onJobReceived = { job ->
                lifecycleScope.launch { handleJob(job) }
            },
            onPollNow = {
                lifecycleScope.launch { doPoll() }
            },
        ).also {
            it.start()
            wsConnected.set(true)
        }
    }

    // -----------------------------------------------------------------------
    // Poll 루프
    // -----------------------------------------------------------------------
    private fun startPollLoop() {
        pollJob = lifecycleScope.launch {
            while (isActive) {
                delay(pollIntervalMs)
                if (DeviceAuth.isConfigured(this@RcsPollingService)) {
                    doPoll()
                }
            }
        }
    }

    private suspend fun doPoll() {
        if (isSending.get()) return
        try {
            val job = apiClient.pollJob() ?: return
            Log.i(TAG, "Poll: got job ${job.job_id}")
            handleJob(job)
        } catch (e: Exception) {
            Log.w(TAG, "Poll error: ${e.message}")
        }
    }

    // -----------------------------------------------------------------------
    // Job 처리
    // -----------------------------------------------------------------------
    private suspend fun handleJob(job: SendJob) {
        if (!isSending.compareAndSet(false, true)) {
            Log.w(TAG, "Already processing a job, skipping ${job.job_id}")
            return
        }

        db.sendJobDao().insert(
            SendJobEntity(
                jobId = job.job_id,
                recipient = job.recipient,
                message = job.message,
                priority = job.priority,
                localStatus = "sending",
            )
        )
        updateNotification("발송 중: ${maskPhone(job.recipient)}")

        val a11y = RcsSendAccessibilityService.instance
        if (a11y == null) {
            Log.w(TAG, "AccessibilityService not available")
            reportResult(job, "failed", null, "접근성 서비스가 비활성화 상태입니다. 설정에서 RCS 자동발송을 허용해주세요.")
            isSending.set(false)
            return
        }

        // 커스텀 키보드를 위해 SharedPreferences 에 pending job 저장
        // RcsSenderKeyboard.onStartInputView() 가 Samsung Messages 화면 진입 시 이 값을 읽어
        // InputConnection.commitText() + performEditorAction(IME_ACTION_SEND) 를 실행한다.
        getSharedPreferences(RcsSenderKeyboard.PREFS_NAME, MODE_PRIVATE).edit()
            .putString(RcsSenderKeyboard.KEY_MESSAGE, job.message)
            .putString(RcsSenderKeyboard.KEY_JOB_ID, job.job_id)
            .putBoolean(RcsSenderKeyboard.KEY_READY, true)
            .apply()
        Log.i(TAG, "Keyboard prefs written for job=${job.job_id}")

        // 화면 켜기 — Android 16 대응 (FULL_WAKE_LOCK 제거)
        val screenWasOff = wakeScreen()
        if (screenWasOff) {
            // WakeScreenActivity가 표시될 시간을 준 뒤 Samsung Messages 실행
            delay(400L)
        }

        val sent = a11y.sendMessage(
            RcsSendAccessibilityService.SendRequest(
                jobId = job.job_id,
                phone = job.recipient,
                message = job.message,
                screenWasOff = screenWasOff,
            ) { status, sendType ->
                lifecycleScope.launch {
                    reportResult(job, status, sendType, null)
                    isSending.set(false)
                    updateNotification("발송 완료 — 다음 작업 대기 중")
                }
            }
        )

        if (!sent) {
            reportResult(job, "failed", null, "AccessibilityService가 사용 중입니다")
            isSending.set(false)
            WakeScreenActivity.finishWake()
        }
    }

    private suspend fun reportResult(job: SendJob, status: String, sendType: String?, error: String?) {
        val isSuccess = status in listOf("sent", "submitted", "confirmed")
        db.sendJobDao().updateStatus(
            jobId = job.job_id,
            status = status,
            sendType = sendType,
            errorMessage = error,
            sentAt = if (isSuccess) Date() else null,
        )
        try {
            apiClient.reportResult(
                jobId = job.job_id,
                status = status,
                sendType = sendType,
                errorMessage = error,
            )
        } catch (e: Exception) {
            Log.w(TAG, "Failed to report result: ${e.message}")
        }
    }

    /**
     * 화면 꺼짐 시 화면을 켠다.
     *
     * Android 16(API 36) 대응:
     *   FULL_WAKE_LOCK은 API 26+에서 deprecated되어 백그라운드 앱에서 화면을 켜지 못함.
     *   대신 WakeScreenActivity를 시작: setShowWhenLocked + setTurnScreenOn (API 27+).
     *   CPU 유지는 PARTIAL_WAKE_LOCK (deprecated 아님) 사용.
     *
     * @return 화면이 꺼져 있었으면 true, 이미 켜져 있었으면 false
     */
    private fun wakeScreen(): Boolean {
        val pm = getSystemService(Context.POWER_SERVICE) as PowerManager
        if (pm.isInteractive) return false  // 이미 화면 켜져 있음

        // CPU 유지 (PARTIAL_WAKE_LOCK — deprecated 아님)
        val wl = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "rcssender::CpuWakeLock")
        wl.acquire(30_000L)

        // 화면 켜기: 투명 Activity 방식 (Android 8.1+ 공식 권장)
        try {
            startActivity(
                Intent(this, WakeScreenActivity::class.java).apply {
                    addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP)
                }
            )
            Log.i(TAG, "WakeScreenActivity launched to turn on screen")
        } catch (e: Exception) {
            Log.w(TAG, "WakeScreenActivity launch failed: ${e.message}")
        }

        return true
    }

    private fun maskPhone(phone: String) =
        if (phone.length >= 8) phone.take(4) + "****" + phone.takeLast(4) else "****"
}
