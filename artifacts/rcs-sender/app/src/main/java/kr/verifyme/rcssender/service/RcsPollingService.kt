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
import kr.verifyme.rcssender.network.DotnamePollClient
import kr.verifyme.rcssender.network.DotnameSmsJob
import kr.verifyme.rcssender.keyboard.RcsSenderKeyboard
import kr.verifyme.rcssender.util.DeviceAuth
import java.util.Date
import java.util.LinkedList
import java.util.UUID
import java.util.concurrent.atomic.AtomicBoolean

/**
 * RCS 발송 포그라운드 서비스 — dotname 직접 연동 버전.
 *
 * smsnow 동작 방식을 RCS로 재구현:
 *   - 60초마다 dotname API에서 대기 메시지 일괄 수신
 *     GET https://www.dotname.co.kr/sendsms.php?dotname=<id>
 *   - 5초마다 큐에서 1건씩 꺼내 Samsung Messages(RCS)로 발송
 *   - 발송 결과는 로컬 DB에만 저장 (verify.me.kr 불필요)
 */
class RcsPollingService : LifecycleService() {

    companion object {
        private const val TAG = "RcsPolling"
        private const val NOTIF_CHANNEL = "rcs_sender_fg"
        private const val NOTIF_ID = 2001

        /** dotname API 폴링 주기 (60초) */
        private const val FETCH_INTERVAL_MS = 60_000L

        /** 발송 간격 (5초) — smsnow 동일 */
        private const val SEND_INTERVAL_MS = 5_000L

        const val ACTION_STOP = "kr.verifyme.rcssender.STOP"

        private var running = false
        fun isRunning() = running
    }

    private lateinit var dotnamePollClient: DotnamePollClient
    private lateinit var db: AppDatabase

    /** 수신된 미발송 메시지 큐 (FIFO) */
    private val pendingQueue: LinkedList<DotnameSmsJob> = LinkedList()
    private val queueLock = Any()

    private val isSending = AtomicBoolean(false)

    private var fetchJob: Job? = null
    private var sendJob: Job? = null

    // -----------------------------------------------------------------------
    // 생명주기
    // -----------------------------------------------------------------------

    override fun onCreate() {
        super.onCreate()
        running = true
        dotnamePollClient = DotnamePollClient(this)
        db = AppDatabase.getInstance(this)
        createNotificationChannel()
        startFg()
        startFetchLoop()
        startSendLoop()
        Log.i(TAG, "RcsPollingService started (dotname direct mode)")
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
        fetchJob?.cancel()
        sendJob?.cancel()
        Log.i(TAG, "RcsPollingService stopped")
        super.onDestroy()
    }

    // -----------------------------------------------------------------------
    // 포그라운드 서비스 알림
    // -----------------------------------------------------------------------

    private fun startFg() {
        val notif = buildNotification("발송 대기 중")
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
            startForeground(NOTIF_ID, notif, ServiceInfo.FOREGROUND_SERVICE_TYPE_REMOTE_MESSAGING)
        } else {
            startForeground(NOTIF_ID, notif)
        }
    }

    private fun createNotificationChannel() {
        val ch = NotificationChannel(NOTIF_CHANNEL, "RCS 발송 서비스", NotificationManager.IMPORTANCE_LOW)
        ch.description = "dotname 서버에서 발송 작업을 받아 삼성 채팅+로 전송합니다"
        ch.setShowBadge(false)
        getSystemService(NotificationManager::class.java).createNotificationChannel(ch)
    }

    private fun buildNotification(text: String): Notification {
        val pi = PendingIntent.getActivity(
            this, 0,
            Intent(this, MainActivity::class.java),
            PendingIntent.FLAG_IMMUTABLE,
        )
        return Notification.Builder(this, NOTIF_CHANNEL)
            .setContentTitle("RCS 발송기")
            .setContentText(text)
            .setSmallIcon(android.R.drawable.ic_dialog_email)
            .setContentIntent(pi)
            .setOngoing(true)
            .build()
    }

    private fun updateNotification(text: String) {
        getSystemService(NotificationManager::class.java).notify(NOTIF_ID, buildNotification(text))
    }

    // -----------------------------------------------------------------------
    // dotname 폴링 루프 (60초마다)
    // -----------------------------------------------------------------------

    private fun startFetchLoop() {
        fetchJob = lifecycleScope.launch {
            while (isActive) {
                if (DeviceAuth.isConfigured(this@RcsPollingService)) {
                    doFetch()
                }
                delay(FETCH_INTERVAL_MS)
            }
        }
    }

    private suspend fun doFetch() {
        try {
            val jobs = dotnamePollClient.fetchPendingJobs()
            if (jobs.isEmpty()) return

            synchronized(queueLock) {
                pendingQueue.addAll(jobs)
                Log.i(TAG, "Fetched ${jobs.size} jobs → queue=${pendingQueue.size}")
            }

            val queueSize = synchronized(queueLock) { pendingQueue.size }
            updateNotification("대기 ${queueSize}건")
        } catch (e: Exception) {
            Log.w(TAG, "Fetch error: ${e.message}")
        }
    }

    // -----------------------------------------------------------------------
    // 발송 루프 (5초마다 1건)
    // -----------------------------------------------------------------------

    private fun startSendLoop() {
        sendJob = lifecycleScope.launch {
            while (isActive) {
                delay(SEND_INTERVAL_MS)
                if (!isSending.get() && DeviceAuth.isConfigured(this@RcsPollingService)) {
                    val next = synchronized(queueLock) { pendingQueue.poll() }
                    if (next != null) {
                        dispatchJob(next)
                    }
                }
            }
        }
    }

    // -----------------------------------------------------------------------
    // Job 발송 처리
    // -----------------------------------------------------------------------

    private fun dispatchJob(job: DotnameSmsJob) {
        if (!isSending.compareAndSet(false, true)) {
            // 발송 중이면 큐 앞에 되돌려 놓기
            synchronized(queueLock) { pendingQueue.addFirst(job) }
            return
        }

        val jobId = UUID.randomUUID().toString()

        lifecycleScope.launch {
            // 로컬 DB에 기록
            db.sendJobDao().insert(
                SendJobEntity(
                    jobId = jobId,
                    recipient = job.to,
                    message = job.text,
                    priority = "normal",
                    localStatus = "sending",
                )
            )
            updateNotification("발송 중: ${maskPhone(job.to)}")

            val a11y = RcsSendAccessibilityService.instance
            if (a11y == null) {
                Log.w(TAG, "AccessibilityService not available")
                db.sendJobDao().updateStatus(
                    jobId = jobId,
                    status = "failed",
                    sendType = null,
                    errorMessage = "접근성 서비스 비활성",
                    sentAt = null,
                )
                isSending.set(false)
                return@launch
            }

            // 커스텀 키보드를 위해 SharedPreferences에 pending job 저장
            getSharedPreferences(RcsSenderKeyboard.PREFS_NAME, MODE_PRIVATE).edit()
                .putString(RcsSenderKeyboard.KEY_MESSAGE, job.text)
                .putString(RcsSenderKeyboard.KEY_JOB_ID, jobId)
                .putBoolean(RcsSenderKeyboard.KEY_READY, true)
                .apply()

            val screenWasOff = wakeScreen()
            if (screenWasOff) delay(400L)

            val sent = a11y.sendMessage(
                RcsSendAccessibilityService.SendRequest(
                    jobId = jobId,
                    phone = job.to,
                    message = job.text,
                    screenWasOff = screenWasOff,
                ) { status, sendType ->
                    lifecycleScope.launch {
                        val isSuccess = status in listOf("sent", "submitted", "confirmed")
                        db.sendJobDao().updateStatus(
                            jobId = jobId,
                            status = status,
                            sendType = sendType,
                            errorMessage = if (isSuccess) null else "발송 실패",
                            sentAt = if (isSuccess) Date() else null,
                        )
                        isSending.set(false)
                        val queueSize = synchronized(queueLock) { pendingQueue.size }
                        updateNotification(if (queueSize > 0) "대기 ${queueSize}건" else "발송 완료 — 대기 중")
                        Log.i(TAG, "Job $jobId → $status (queue=$queueSize)")
                    }
                }
            )

            if (!sent) {
                db.sendJobDao().updateStatus(
                    jobId = jobId, status = "failed",
                    sendType = null, errorMessage = "AccessibilityService 사용 불가", sentAt = null,
                )
                isSending.set(false)
                WakeScreenActivity.finishWake()
            }
        }
    }

    // -----------------------------------------------------------------------
    // 화면 켜기
    // -----------------------------------------------------------------------

    private fun wakeScreen(): Boolean {
        val pm = getSystemService(Context.POWER_SERVICE) as PowerManager
        if (pm.isInteractive) return false

        val wl = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "rcssender::CpuWakeLock")
        wl.acquire(30_000L)

        try {
            startActivity(
                Intent(this, WakeScreenActivity::class.java).apply {
                    addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP)
                }
            )
        } catch (e: Exception) {
            Log.w(TAG, "WakeScreen launch failed: ${e.message}")
        }
        return true
    }

    private fun maskPhone(phone: String) =
        if (phone.length >= 8) phone.take(4) + "****" + phone.takeLast(4) else "****"
}
