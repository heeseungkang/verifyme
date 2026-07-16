package kr.verifyme.rcssender.service

import android.app.*
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.net.ConnectivityManager
import android.net.NetworkCapabilities
import android.os.*
import android.util.Log
import androidx.lifecycle.LifecycleService
import androidx.lifecycle.lifecycleScope
import androidx.work.*
import kotlinx.coroutines.*
import kotlinx.coroutines.channels.Channel
import kr.verifyme.rcssender.MainActivity
import kr.verifyme.rcssender.R
import kr.verifyme.rcssender.WakeScreenActivity
import kr.verifyme.rcssender.data.AppDatabase
import kr.verifyme.rcssender.data.SendJobEntity
import kr.verifyme.rcssender.keyboard.RcsSenderKeyboard
import kr.verifyme.rcssender.network.*
import kr.verifyme.rcssender.util.DeviceAuth
import kr.verifyme.rcssender.util.PollLogger
import kr.verifyme.rcssender.util.SentBoxReader
import java.util.Calendar
import java.util.Collections
import java.util.Date
import java.util.UUID
import java.util.concurrent.TimeUnit

/**
 * RCS 발송 포그라운드 서비스 — 배터리 최적화 + 백그라운드 신뢰성 버전.
 *
 * 두 소스 동시 운용:
 *   ① dotname 직접 폴링 (60~120s 적응형)
 *   ② verify.me.kr WebSocket push + REST 폴링 폴백 (30s)
 *
 * 최적화:
 *   - Channel<InternalSmsJob> 사용 → 빈 큐일 때 CPU 소비 없음 (5s 폴링 제거)
 *   - 폴링/발송 중 PARTIAL_WAKE_LOCK으로 Doze 방지
 *   - 오프라인 시 네트워크 요청 스킵
 *   - dotname 빈 응답 연속 시 60s→120s 백오프
 *   - WorkManager 워치독 등록 (15분 주기 서비스 생존 확인)
 */
class RcsPollingService : LifecycleService() {

    companion object {
        private const val TAG = "RcsPolling"
        private const val NOTIF_CHANNEL = "rcs_sender_fg"
        private const val NOTIF_ID = 2001

        private const val DOTNAME_FETCH_MIN_MS =  60_000L   // 기본 폴링 주기
        private const val DOTNAME_FETCH_MAX_MS = 120_000L   // 빈 응답 연속 시 최대 주기
        private const val DOTNAME_BACKOFF_STEP =  30_000L   // 빈 응답 1회당 증가량
        private const val WEBHOOK_POLL_MS      =  30_000L   // REST 폴백 주기
        private const val WAKELOCK_FETCH_MS    =  30_000L   // 폴링용 웨이크락 최대 유지시간
        private const val WAKELOCK_SEND_MS     = 120_000L   // 발송용 웨이크락 최대 유지시간

        const val ACTION_STOP  = "kr.verifyme.rcssender.STOP"
        const val ACTION_RETRY = "kr.verifyme.rcssender.RETRY"

        /** 성공으로 간주하는 발송 상태 */
        private val SUCCESS_STATUSES = listOf("sent", "submitted", "confirmed")

        private var running = false
        fun isRunning() = running

        /** WorkManager 워치독 등록 (BootReceiver / Service 시작 시 호출) */
        fun scheduleWatchdog(ctx: Context) {
            val req = PeriodicWorkRequestBuilder<ServiceWatchdogWorker>(15, TimeUnit.MINUTES)
                .setInitialDelay(5, TimeUnit.MINUTES)
                .setConstraints(Constraints.NONE)
                .build()
            WorkManager.getInstance(ctx).enqueueUniquePeriodicWork(
                "rcs_watchdog",
                ExistingPeriodicWorkPolicy.UPDATE,
                req,
            )
        }
    }

    private lateinit var dotnamePollClient: DotnamePollClient
    private lateinit var apiClient: ApiClient
    private var wsClient: SmsWebSocketClient? = null
    private lateinit var db: AppDatabase
    private lateinit var wakeLock: PowerManager.WakeLock

    /** 두 소스의 job을 합치는 코루틴 채널 — 비어있으면 소비자가 suspend하여 CPU 낭비 없음 */
    private val jobChannel = Channel<InternalSmsJob>(Channel.UNLIMITED)

    /** 이미 처리한 dotname job id — 서비스 재시작 전까지 중복 발송 방지 */
    private val processedDotnameIds = Collections.synchronizedSet(mutableSetOf<String>())

    private var dotnameIntervalMs = DOTNAME_FETCH_MIN_MS
    private var dotnameJob: Job? = null
    private var webhookPollJob: Job? = null
    private var sendJob: Job? = null

    // -------------------------------------------------------------------------
    // 생명주기
    // -------------------------------------------------------------------------

    override fun onCreate() {
        super.onCreate()
        running = true

        val pm = getSystemService(Context.POWER_SERVICE) as PowerManager
        wakeLock = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "rcssender::Processing")
            .also { it.setReferenceCounted(false) }

        dotnamePollClient = DotnamePollClient(this)
        apiClient = ApiClient(this)
        db = AppDatabase.getInstance(this)

        createNotificationChannel()
        try {
            startFg()
        } catch (e: Exception) {
            Log.e(TAG, "startForeground 실패 — 알림 권한을 확인하세요: ${e.message}")
            running = false
            stopSelf()
            return
        }

        // 하루가 지난 이력 자동 삭제 (서비스 기동 시 1회)
        lifecycleScope.launch(Dispatchers.IO) {
            val cutoff = Date(System.currentTimeMillis() - 24 * 60 * 60 * 1000L)
            val deleted = db.sendJobDao().deleteOlderThan(cutoff)
            if (deleted > 0) Log.i(TAG, "오래된 이력 $deleted 건 삭제 (24h 초과)")
        }

        PollLogger.clear()
        if (DeviceAuth.isDotnameConfigured(this)) {
            startDotnameLoop()
            Log.i(TAG, "dotname 폴링 활성화")
            PollLogger.log("🚀 서비스 시작 — dotname 폴링 활성화 (60s 주기)")
        }
        if (DeviceAuth.isWebhookConfigured(this)) {
            startWebhookPollLoop()
            startWebSocket()
            Log.i(TAG, "webhook 클라이언트 활성화")
            PollLogger.log("🚀 webhook 클라이언트 활성화")
        }
        if (!DeviceAuth.isDotnameConfigured(this) && !DeviceAuth.isWebhookConfigured(this)) {
            PollLogger.log("⚠️ dotname ID 미설정 — [설정]에서 입력 필요")
        }
        startSendLoop()
        scheduleWatchdog(this)

        Log.i(TAG, "RcsPollingService started")
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        super.onStartCommand(intent, flags, startId)
        when (intent?.action) {
            ACTION_STOP -> { stopSelf(); return START_NOT_STICKY }
            ACTION_RETRY -> {
                val jobId = intent.getStringExtra("job_id") ?: return START_STICKY
                lifecycleScope.launch(Dispatchers.IO) {
                    val entity = db.sendJobDao().getByJobId(jobId) ?: return@launch
                    db.sendJobDao().updateStatus(jobId, "queued", null, null, null)
                    val retryJob = InternalSmsJob(
                        jobId        = UUID.randomUUID().toString(),
                        to           = entity.recipient,
                        message      = entity.message,
                        source       = JobSource.DOTNAME,
                    )
                    jobChannel.send(retryJob)
                    PollLogger.log("🔄 재발송 대기열 추가: ...${entity.recipient.takeLast(4)}")
                }
            }
        }
        return START_STICKY
    }

    override fun onDestroy() {
        running = false
        dotnameJob?.cancel()
        webhookPollJob?.cancel()
        sendJob?.cancel()
        wsClient?.stop()
        jobChannel.close()
        if (wakeLock.isHeld) wakeLock.release()
        Log.i(TAG, "RcsPollingService stopped")
        super.onDestroy()
    }

    // -------------------------------------------------------------------------
    // 포그라운드 알림
    // -------------------------------------------------------------------------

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
        ch.description = "dotname / webhook 작업을 받아 삼성 채팅+로 발송합니다"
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

    // -------------------------------------------------------------------------
    // 네트워크 확인
    // -------------------------------------------------------------------------

    private fun isNetworkAvailable(): Boolean {
        val cm = getSystemService(Context.CONNECTIVITY_SERVICE) as ConnectivityManager
        val network = cm.activeNetwork ?: return false
        val caps = cm.getNetworkCapabilities(network) ?: return false
        return caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET) &&
               caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_VALIDATED)
    }

    // -------------------------------------------------------------------------
    // ① dotname 폴링 루프 — 적응형 간격 (60~120s)
    // -------------------------------------------------------------------------

    private fun startDotnameLoop() {
        dotnameJob = lifecycleScope.launch(Dispatchers.IO) {
            while (isActive) {
                if (isNetworkAvailable()) {
                    val found = doFetchDotname()
                    // 빈 응답 연속 → 백오프; job 발견 → 즉시 리셋
                    dotnameIntervalMs = if (found > 0) {
                        DOTNAME_FETCH_MIN_MS
                    } else {
                        minOf(dotnameIntervalMs + DOTNAME_BACKOFF_STEP, DOTNAME_FETCH_MAX_MS)
                    }
                } else {
                    Log.d(TAG, "[dotname] 오프라인 — 스킵")
                }
                delay(dotnameIntervalMs)
            }
        }
    }

    /** @return 새로 큐에 추가된 job 수 */
    private suspend fun doFetchDotname(): Int {
        acquireWakeLock(WAKELOCK_FETCH_MS)
        return try {
            val jobs = dotnamePollClient.fetchPendingJobs()

            // published=="0"(미발송)이고 이미 처리하지 않은 건만 처리
            val newJobs = jobs.filter { j ->
                j.published == "0" &&
                (j.id.isBlank() || j.id !in processedDotnameIds)
            }

            if (newJobs.isNotEmpty()) {
                val internal = newJobs.map { j ->
                    if (j.id.isNotBlank()) processedDotnameIds.add(j.id)
                    InternalSmsJob(
                        jobId        = UUID.randomUUID().toString(),
                        to           = j.to,
                        message      = j.text,
                        source       = JobSource.DOTNAME,
                        dotnameJobId = j.id.ifBlank { null },
                    )
                }
                internal.forEach { jobChannel.send(it) }
                Log.i(TAG, "[dotname] ${newJobs.size}건 신규 추가 (전체 ${jobs.size}건 수신)")
                PollLogger.log("✅ 신규 ${newJobs.size}건 발송 대기열 추가 (전체 ${jobs.size}건 중)")
                updateNotification("dotname ${newJobs.size}건 수신")
            } else if (jobs.isNotEmpty()) {
                Log.i(TAG, "[dotname] 전체 ${jobs.size}건 수신 — 모두 이미 처리됨(published 또는 중복)")
                PollLogger.log("ℹ️ ${jobs.size}건 수신 — 모두 이미 처리된 항목")
            } else {
                PollLogger.log("— 대기 중인 발송 없음")
            }

            newJobs.size
        } catch (e: Exception) {
            Log.w(TAG, "[dotname] fetch 오류: ${e.message}")
            0
        } finally {
            releaseWakeLock()
        }
    }

    // -------------------------------------------------------------------------
    // ② webhook REST 폴링 루프 (30s 폴백)
    // -------------------------------------------------------------------------

    private fun startWebhookPollLoop() {
        webhookPollJob = lifecycleScope.launch(Dispatchers.IO) {
            while (isActive) {
                delay(WEBHOOK_POLL_MS)
                if (isNetworkAvailable()) doFetchWebhook()
                else Log.d(TAG, "[webhook] 오프라인 — 스킵")
            }
        }
    }

    private suspend fun doFetchWebhook() {
        acquireWakeLock(WAKELOCK_FETCH_MS)
        try {
            val job = apiClient.pollJob() ?: return
            enqueueWebhookJob(job)
            Log.i(TAG, "[webhook] poll job: ${job.job_id}")
        } catch (e: Exception) {
            Log.w(TAG, "[webhook] poll 오류: ${e.message}")
        } finally {
            releaseWakeLock()
        }
    }

    // -------------------------------------------------------------------------
    // ③ WebSocket 실시간 push
    // -------------------------------------------------------------------------

    private fun startWebSocket() {
        wsClient = SmsWebSocketClient(
            ctx = this,
            onJobReceived = { job ->
                enqueueWebhookJob(job)
                Log.i(TAG, "[ws] job 수신: ${job.job_id}")
            },
            onPollNow = {
                lifecycleScope.launch(Dispatchers.IO) { doFetchWebhook() }
            }
        )
        wsClient?.start()
    }

    private fun enqueueWebhookJob(job: SendJob) {
        val internal = InternalSmsJob(
            jobId    = job.job_id,
            to       = job.recipient,
            message  = job.message,
            source   = JobSource.WEBHOOK,
            apiJobId = job.job_id,
            priority = job.priority,
        )
        lifecycleScope.launch { jobChannel.send(internal) }
    }

    // -------------------------------------------------------------------------
    // 발송 루프 — Channel suspend 방식: 빈 큐에서는 CPU 소비 없음
    // -------------------------------------------------------------------------

    private fun startSendLoop() {
        sendJob = lifecycleScope.launch {
            for (job in jobChannel) {
                dispatchJobSuspend(job)
            }
        }
    }

    // -------------------------------------------------------------------------
    // Job 발송 처리 (suspending — 완료될 때까지 다음 job 처리 안 함)
    // -------------------------------------------------------------------------

    /** 오늘 자정(00:00:00)의 Date 반환 */
    private fun todayMidnight(): Date = Calendar.getInstance().apply {
        set(Calendar.HOUR_OF_DAY, 0)
        set(Calendar.MINUTE, 0)
        set(Calendar.SECOND, 0)
        set(Calendar.MILLISECOND, 0)
    }.time

    private suspend fun dispatchJobSuspend(job: InternalSmsJob) {
        acquireWakeLock(WAKELOCK_SEND_MS)
        try {
            // ── 중복 발송 방지 ①: 앱 이력 DB — 오늘 동일 수신자+동일 내용 성공 건 ──
            var alreadySent = withContext(Dispatchers.IO) {
                db.sendJobDao().countSentSameTodayTo(
                    recipient = job.to,
                    message   = job.message,
                    since     = todayMidnight(),
                ) > 0
            }
            var dupSource = "앱 이력"
            // ── 중복 발송 방지 ②: 기기 발송함(오늘 실제 발송된 문자/RCS 기록) ──
            if (!alreadySent) {
                val inBox = withContext(Dispatchers.IO) {
                    SentBoxReader.wasSentSince(
                        this@RcsPollingService, job.to, job.message, todayMidnight().time,
                    )
                }
                if (inBox == true) { alreadySent = true; dupSource = "기기 발송함" }
            }
            if (alreadySent) {
                db.sendJobDao().insert(
                    SendJobEntity(
                        jobId        = job.jobId,
                        recipient    = job.to,
                        message      = job.message,
                        priority     = job.priority,
                        localStatus  = "skipped",
                        errorMessage = "오늘 이미 발송 완료된 내역 ($dupSource)",
                    )
                )
                PollLogger.log("⏭ 중복 스킵: ${maskPhone(job.to)} — 오늘 이미 발송됨 ($dupSource)")
                Log.i(TAG, "중복 발송 스킵: ${job.jobId} → ${maskPhone(job.to)}")
                // webhook job이면 서버에도 skipped 보고
                if (job.source == JobSource.WEBHOOK && job.apiJobId != null) {
                    try {
                        withContext(Dispatchers.IO) {
                            apiClient.reportResult(job.apiJobId, "skipped", null, "오늘 이미 발송 완료된 내역")
                        }
                    } catch (_: Exception) {}
                }
                return
            }
            // ── 정상 발송 ──────────────────────────────────────────────────
            db.sendJobDao().insert(
                SendJobEntity(
                    jobId       = job.jobId,
                    recipient   = job.to,
                    message     = job.message,
                    priority    = job.priority,
                    localStatus = "sending",
                )
            )
            updateNotification("발송 중: ${maskPhone(job.to)}")
            PollLogger.log("📤 발송 시작: ${maskPhone(job.to)} [${job.source}]")

            val sendStartMs = System.currentTimeMillis() - 5_000L
            var (status, sendType, error) = performSendAttempt(job)

            // ── 발송 검증: 기기 발송함에 실제 기록됐는지 확인 ──
            if (status in SUCCESS_STATUSES) {
                when (verifySentInBox(job.to, job.message, sendStartMs)) {
                    true -> {
                        status = "confirmed"
                        PollLogger.log("🔎 발송함 기록 확인: ${maskPhone(job.to)} — 실제 발송 완료")
                    }
                    null -> PollLogger.log("ℹ️ 문자 읽기 권한 없음 — 발송함 검증 생략")
                    false -> {
                        // ⚠️ RCS(채팅+)는 content://sms에 기록되지 않을 수 있음.
                        // 미기록만으로 재발송하면 정상 발송 건까지 중복 전송될 위험이 있어
                        // 발송 타입이 SMS로 확인된 경우에만 재발송한다.
                        if (sendType != "sms") {
                            PollLogger.log("ℹ️ RCS 발송 — 발송함 미기록은 정상일 수 있어 재발송 생략")
                        } else {
                            PollLogger.log("⚠️ SMS 발송함에 기록 없음 (미발송 추정) — 자동 재발송 1회")
                            Log.w(TAG, "발송함 미확인 → 재시도: ${job.jobId}")
                            acquireWakeLock(WAKELOCK_SEND_MS)
                            val retry = performSendAttempt(job)
                            status = retry.first
                            sendType = retry.second
                            error = retry.third
                            if (status in SUCCESS_STATUSES) {
                                when (verifySentInBox(job.to, job.message, sendStartMs)) {
                                    true -> {
                                        status = "confirmed"
                                        PollLogger.log("🔎 재발송 후 발송함 확인됨: ${maskPhone(job.to)}")
                                    }
                                    null -> {}
                                    false -> {
                                        if (retry.second != "sms") {
                                            PollLogger.log("ℹ️ 재발송이 RCS로 전환됨 — 발송함 미기록 허용")
                                        } else {
                                            status = "failed"
                                            error = "재시도 후에도 발송함에서 확인 안 됨"
                                            PollLogger.log("❌ 재시도 후에도 발송함 미확인 — 실패 처리")
                                        }
                                    }
                                }
                            }
                        }
                    }
                }
            }

            finishJob(job, status, sendType, if (status in SUCCESS_STATUSES) null else (error ?: "발송 실패"))

        } finally {
            releaseWakeLock()
        }
    }

    /** 한 번의 발송 시도 — (status, sendType, error) 반환 */
    private suspend fun performSendAttempt(job: InternalSmsJob): Triple<String, String?, String?> {
        val a11y = RcsSendAccessibilityService.instance
        if (a11y == null) {
            Log.w(TAG, "접근성 서비스 비활성")
            PollLogger.log("❌ 접근성 서비스 비활성 — 발송 불가")
            return Triple("failed", null, "접근성 서비스 비활성")
        }

        getSharedPreferences(RcsSenderKeyboard.PREFS_NAME, MODE_PRIVATE).edit()
            .putString(RcsSenderKeyboard.KEY_MESSAGE, job.message)
            .putString(RcsSenderKeyboard.KEY_JOB_ID, job.jobId)
            .putBoolean(RcsSenderKeyboard.KEY_READY, true)
            .apply()

        val screenWasOff = wakeScreen()
        if (screenWasOff) delay(400L)

        // 콜백을 suspend로 브릿지
        val result = CompletableDeferred<Pair<String, String?>>()

        val sent = a11y.sendMessage(
            RcsSendAccessibilityService.SendRequest(
                jobId        = job.jobId,
                phone        = job.to,
                message      = job.message,
                screenWasOff = screenWasOff,
            ) { status, sendType ->
                result.complete(Pair(status, sendType))
            }
        )

        if (!sent) {
            WakeScreenActivity.finishWake()
            return Triple("failed", null, "AccessibilityService 사용 불가")
        }

        val (status, sendType) = try {
            withTimeout(65_000L) { result.await() }
        } catch (e: TimeoutCancellationException) {
            Log.w(TAG, "발송 타임아웃: ${job.jobId}")
            Pair("failed", null)
        }
        return Triple(status, sendType, if (status in SUCCESS_STATUSES) null else "발송 실패")
    }

    /**
     * 기기 발송함에서 실제 발송 기록을 확인 — 최대 12초 동안 2초 간격 폴링.
     * @return true=확인됨, false=기록 없음, null=READ_SMS 권한 없음(검증 불가)
     */
    private suspend fun verifySentInBox(to: String, message: String, sinceMs: Long): Boolean? {
        repeat(6) {
            val r = withContext(Dispatchers.IO) {
                SentBoxReader.wasSentSince(this@RcsPollingService, to, message, sinceMs)
            }
            if (r != false) return r
            delay(2_000L)
        }
        return false
    }

    private suspend fun finishJob(
        job: InternalSmsJob,
        status: String,
        sendType: String?,
        errorMessage: String?,
    ) {
        val isSuccess = status in listOf("sent", "submitted", "confirmed")
        db.sendJobDao().updateStatus(
            jobId        = job.jobId,
            status       = status,
            sendType     = sendType,
            errorMessage = errorMessage,
            sentAt       = if (isSuccess) Date() else null,
        )

        if (job.source == JobSource.WEBHOOK && job.apiJobId != null) {
            try {
                withContext(Dispatchers.IO) {
                    apiClient.reportResult(job.apiJobId, status, sendType, errorMessage)
                }
                Log.d(TAG, "[webhook] 결과 보고: ${job.apiJobId} → $status")
            } catch (e: Exception) {
                Log.w(TAG, "[webhook] 결과 보고 실패: ${e.message}")
            }
        }

        val label = if (isSuccess) "발송 완료 — 대기 중" else "발송 실패: ${maskPhone(job.to)}"
        updateNotification(label)
        Log.i(TAG, "Job ${job.jobId} [${job.source}] → $status")
        if (isSuccess) {
            PollLogger.log("✅ 발송 완료: ${maskPhone(job.to)} → $status" + (if (sendType != null) " ($sendType)" else ""))
        } else {
            PollLogger.log("❌ 발송 실패: ${maskPhone(job.to)} — ${errorMessage ?: status}")
        }
    }

    // -------------------------------------------------------------------------
    // 화면 켜기
    // -------------------------------------------------------------------------

    private fun wakeScreen(): Boolean {
        val pm = getSystemService(Context.POWER_SERVICE) as PowerManager
        if (pm.isInteractive) return false
        try {
            startActivity(
                Intent(this, WakeScreenActivity::class.java).apply {
                    addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP)
                }
            )
        } catch (e: Exception) {
            Log.w(TAG, "WakeScreen 실패: ${e.message}")
        }
        return true
    }

    // -------------------------------------------------------------------------
    // 웨이크락 헬퍼
    // -------------------------------------------------------------------------

    @Synchronized
    private fun acquireWakeLock(timeoutMs: Long) {
        if (!wakeLock.isHeld) wakeLock.acquire(timeoutMs)
    }

    @Synchronized
    private fun releaseWakeLock() {
        if (wakeLock.isHeld) wakeLock.release()
    }

    private fun maskPhone(phone: String) =
        if (phone.length >= 8) phone.take(4) + "****" + phone.takeLast(4) else "****"
}
