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
import kr.verifyme.rcssender.util.SentMessageChecker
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

        const val ACTION_STOP       = "kr.verifyme.rcssender.STOP"
        const val ACTION_RETRY      = "kr.verifyme.rcssender.RETRY"
        const val ACTION_RETRY_ALL  = "kr.verifyme.rcssender.RETRY_ALL"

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

    /**
     * 이미 처리한 dotname job 키 (id 있으면 id, 없으면 "to::text") —
     * 서비스 재시작 전까지 중복 발송 방지
     */
    private val processedDotnameIds = Collections.synchronizedSet(mutableSetOf<String>())

    /**
     * 이미 큐에 넣은 webhook job_id — WebSocket push + REST 폴링 동시 수신 시 중복 방지
     * 발송 완료 후 제거하지 않음 (서비스 재시작 전까지 재수신 방지)
     */
    private val processedWebhookIds = Collections.synchronizedSet(mutableSetOf<String>())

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

        PollLogger.clear()

        // 발송 루프는 채널 소비만 하므로 먼저 시작해도 안전
        startSendLoop()
        scheduleWatchdog(this)

        // ★ DB 복원 완료 후에 폴링 루프를 시작해야 Race Condition을 막을 수 있음 ★
        //
        // 이전 코드: lifecycleScope.launch(IO) { 복원 } 다음 줄에서 바로 startDotnameLoop()
        //   → 복원 코루틴이 끝나기 전에 dotname 폴링이 시작돼
        //     processedDotnameIds가 비어 있는 상태에서 이미 'queued'인 job을
        //     채널에 중복 주입 → 같은 문자 2~3회 발송
        //
        // 수정: 복원 완료 후 withContext(Main)으로 루프 시작
        lifecycleScope.launch(Dispatchers.IO) {
            val since24h = Date(System.currentTimeMillis() - 24 * 60 * 60 * 1000L)
            val deleted = db.sendJobDao().deleteOlderThan(since24h)
            if (deleted > 0) Log.i(TAG, "오래된 이력 $deleted 건 삭제 (24h 초과)")

            // 서비스 강제 종료로 'sending' 상태에 멈춘 건 → 'queued'로 복구 후 재시도
            val resetCount = db.sendJobDao().resetSendingToQueued()
            if (resetCount > 0) {
                Log.i(TAG, "중단된 sending 건 $resetCount 건 → queued 복구")
                PollLogger.log("🔄 재시작 — 중단된 발송 $resetCount 건 큐 복구")
            }

            // 24h 이내 성공 발송 이력 → processedDotnameIds 복원 (재발송 방지)
            val sentJobs = db.sendJobDao().getSuccessfullySentSince(since24h)
            if (sentJobs.isNotEmpty()) {
                sentJobs.forEach { j -> processedDotnameIds.add("${j.recipient}::${j.message}") }
                Log.i(TAG, "재시작 — 24h 발송 이력 ${sentJobs.size}건 중복방지 캐시 복원")
                PollLogger.log("🔄 재시작 — 발송 이력 ${sentJobs.size}건 중복방지 캐시 복원")
            }

            // 미처리 'queued' 건 → processedDotnameIds 등록 + jobChannel 재주입
            // (채널이 인메모리라 서비스가 죽으면 소실되는 것을 DB로 보완)
            val queuedJobs = db.sendJobDao().getQueuedJobs()
            if (queuedJobs.isNotEmpty()) {
                queuedJobs.forEach { j ->
                    processedDotnameIds.add("${j.recipient}::${j.message}")
                    jobChannel.send(
                        InternalSmsJob(
                            jobId    = j.jobId,
                            to       = j.recipient,
                            message  = j.message,
                            source   = JobSource.DOTNAME,
                            priority = j.priority,
                        )
                    )
                }
                Log.i(TAG, "재시작 — 미처리 대기 ${queuedJobs.size}건 채널 재주입")
                PollLogger.log("🔄 재시작 — 미처리 ${queuedJobs.size}건 큐 재주입")
            }

            // DB 복원 완료 → processedDotnameIds가 완전히 채워진 후 폴링 루프 시작
            withContext(kotlinx.coroutines.Dispatchers.Main) {
                val dotnameOk = DeviceAuth.isDotnameConfigured(this@RcsPollingService)
                val webhookOk = DeviceAuth.isWebhookConfigured(this@RcsPollingService)
                if (dotnameOk) {
                    startDotnameLoop()
                    Log.i(TAG, "dotname 폴링 활성화")
                    PollLogger.log("🚀 서비스 시작 — dotname 폴링 활성화 (60s 주기)")
                }
                if (webhookOk) {
                    startWebhookPollLoop()
                    startWebSocket()
                    Log.i(TAG, "webhook 클라이언트 활성화")
                    PollLogger.log("🚀 webhook 클라이언트 활성화")
                }
                if (!dotnameOk && !webhookOk) {
                    PollLogger.log("⚠️ dotname ID 미설정 — [설정]에서 입력 필요")
                }
            }
        }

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
            ACTION_RETRY_ALL -> {
                lifecycleScope.launch(Dispatchers.IO) {
                    val failedJobs = db.sendJobDao().getFailedJobs()
                    if (failedJobs.isEmpty()) return@launch
                    failedJobs.forEach { entity ->
                        db.sendJobDao().updateStatus(entity.jobId, "queued", null, null, null)
                        val retryJob = InternalSmsJob(
                            jobId   = UUID.randomUUID().toString(),
                            to      = entity.recipient,
                            message = entity.message,
                            source  = JobSource.DOTNAME,
                        )
                        jobChannel.send(retryJob)
                    }
                    PollLogger.log("🔄 일괄 재발송: ${failedJobs.size}건 대기열 추가")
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
            // ① contentKey("to::text") — DB 프리로드(재시작 후 복원)와 동일 키 → 재발송 차단
            // ② idKey(dotname job ID) — 세션 내 동일 ID 재수신 빠른 차단 (보조)
            // ★ filter 안에서 add() — 같은 응답에 동일 키가 두 번 나와도 두 번째는 false로 제거됨
            val newJobs = jobs.filter { j ->
                j.published == "0" && run {
                    val contentKey = "${j.to}::${j.text}"
                    // contentKey 먼저 확인: DB 프리로드 키와 동일 → 재시작 후 재발송 차단
                    if (!processedDotnameIds.add(contentKey)) return@run false
                    // ID가 있으면 ID도 등록 (세션 내 동일 ID 중복 방지)
                    if (j.id.isNotBlank()) processedDotnameIds.add(j.id)
                    true
                }
            }

            if (newJobs.isNotEmpty()) {
                val internal = newJobs.map { j ->
                    InternalSmsJob(
                        jobId        = UUID.randomUUID().toString(),
                        to           = j.to,
                        message      = j.text,
                        source       = JobSource.DOTNAME,
                        dotnameJobId = j.id.ifBlank { null },
                    )
                }
                // ★ 채널 추가 전에 DB에 먼저 'queued'로 저장
                // → 서비스가 강제 종료돼도 재시작 시 복원, 채널 소실 방지
                internal.forEach { job ->
                    db.sendJobDao().insertIfAbsent(
                        SendJobEntity(
                            jobId       = job.jobId,
                            recipient   = job.to,
                            message     = job.message,
                            priority    = job.priority,
                            localStatus = "queued",
                        )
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
        // WebSocket push + REST 폴링이 같은 job_id를 동시에 전달할 때 중복 방지
        if (job.job_id.isNotBlank() && !processedWebhookIds.add(job.job_id)) {
            Log.d(TAG, "[webhook] 중복 job_id 무시: ${job.job_id}")
            PollLogger.log("⏭️ webhook 중복 무시: ${job.job_id.takeLast(8)}")
            return
        }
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

    private suspend fun dispatchJobSuspend(job: InternalSmsJob) {
        acquireWakeLock(WAKELOCK_SEND_MS)
        try {
            // ── 중복 방지 ①: 로컬 DB (오늘 자정 이후 동일 번호+내용 처리 중 or 완료 이력) ──
            // Calendar 기준 "오늘" — 자정 넘어도 어제 발송분은 허용
            val todayMidnight = Date(SentMessageChecker.todayMidnightMs())
            val dbDup = db.sendJobDao().countRecentSent(job.to, job.message, todayMidnight) > 0
            if (dbDup) {
                PollLogger.log("⏭️ 오늘 중복 건너뜀 (로컬DB): ${maskPhone(job.to)}")
                Log.i(TAG, "오늘 중복 발송 차단 (로컬DB): ${job.jobId}")
                // 서버에 결과 보고만 (DB INSERT 없이 skip — INSERT 없는 상태에서 finishJob 호출 금지)
                if (job.source == JobSource.WEBHOOK && job.apiJobId != null) {
                    runCatching { withContext(Dispatchers.IO) {
                        apiClient.reportResult(job.apiJobId, "confirmed", null, null)
                    }}
                }
                updateNotification("발송 대기 중")
                return
            }

            // ── 중복 방지 ②: SMS 발송함 ContentProvider (오늘 자정 이후 동일 내용) ──
            val smsDup = withContext(Dispatchers.IO) {
                SentMessageChecker.wasSentToday(this@RcsPollingService, job.to, job.message)
            }
            if (smsDup) {
                PollLogger.log("⏭️ 오늘 중복 건너뜀 (발송함): ${maskPhone(job.to)}")
                Log.i(TAG, "오늘 중복 발송 차단 (발송함): ${job.jobId}")
                if (job.source == JobSource.WEBHOOK && job.apiJobId != null) {
                    runCatching { withContext(Dispatchers.IO) {
                        apiClient.reportResult(job.apiJobId, "confirmed", null, null)
                    }}
                }
                updateNotification("발송 대기 중")
                return
            }

            // dotname 경로: 이미 'queued'로 사전 삽입돼 있음 → IGNORE 후 'sending'으로 갱신
            // webhook 경로: DB에 없는 경우 새로 'queued' 삽입 → 바로 'sending'으로 갱신
            db.sendJobDao().insertIfAbsent(
                SendJobEntity(
                    jobId       = job.jobId,
                    recipient   = job.to,
                    message     = job.message,
                    priority    = job.priority,
                    localStatus = "queued",
                )
            )
            db.sendJobDao().updateStatus(job.jobId, "sending", null, null, null)
            updateNotification("발송 중: ${maskPhone(job.to)}")
            PollLogger.log("📤 발송 시작: ${maskPhone(job.to)} [${job.source}]")

            val a11y = RcsSendAccessibilityService.instance
            if (a11y == null) {
                Log.w(TAG, "접근성 서비스 비활성")
                PollLogger.log("❌ 접근성 서비스 비활성 — 발송 불가")
                finishJob(job, "failed", null, "접근성 서비스 비활성")
                return
            }

            getSharedPreferences(RcsSenderKeyboard.PREFS_NAME, MODE_PRIVATE).edit()
                .putString(RcsSenderKeyboard.KEY_MESSAGE, job.message)
                .putString(RcsSenderKeyboard.KEY_JOB_ID, job.jobId)
                .putBoolean(RcsSenderKeyboard.KEY_READY, true)
                .apply()

            val screenWasOff = wakeScreen()
            if (screenWasOff) delay(400L)

            // ── 발송 직전 최종 중복 확인 (방어선 3) ──────────────────────────────
            // Race condition·타임아웃 재시도로 실제 전송됐지만 DB 상태가 늦게 갱신된 경우,
            // 또는 같은 세션 내 중복 job이 채널에 남은 경우를 최종 차단.
            // content://sms/sent + content://mms-sms/ (SMS·RCS 모두) 최근 10분 검색.
            val preSendDup = withContext(Dispatchers.IO) {
                SentMessageChecker.wasSentVeryRecently(this@RcsPollingService, job.to, job.message)
            }
            if (preSendDup) {
                Log.i(TAG, "발송 직전 중복 감지(10분 발송함): ${job.jobId}")
                PollLogger.log("⏭️ 발송 직전 중복 차단 (SMS/RCS 발송함 10분): ${maskPhone(job.to)}")
                finishJob(job, "confirmed", null, null)
                WakeScreenActivity.finishWake()
                return
            }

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
                finishJob(job, "failed", null, "AccessibilityService 사용 불가")
                WakeScreenActivity.finishWake()
                return
            }

            val (status, sendType) = try {
                // 90s 타임아웃: RCS는 Samsung Messages 내부 처리 후 콜백까지 길게 걸릴 수 있음
                withTimeout(90_000L) { result.await() }
            } catch (e: TimeoutCancellationException) {
                Log.w(TAG, "발송 타임아웃(90s): ${job.jobId}")
                PollLogger.log("⏰ 타임아웃(90s) — 발송함 폴링으로 실제 전송 여부 확인 중: ${maskPhone(job.to)}")
                // ── 타임아웃이어도 실제로는 전송됐을 수 있음 ──────────────────────
                // 과거: wasSentVeryRecently 1회 → ContentProvider 기록 지연이면 놓쳐서 false 반환
                //       → failed 처리 → 재시도 = 중복 발송
                // 개선: verifyInSentBox(retries=10, interval=3s = 최대 30초 폴링)로 교체
                //       RCS는 비동기 기록이라 수십 초 지연이 발생할 수 있음
                val confirmedOnTimeout = withContext(Dispatchers.IO) {
                    SentMessageChecker.verifyInSentBox(
                        this@RcsPollingService, job.to, job.message,
                        retries    = 10,
                        intervalMs = 3_000L,   // 10회 × 3초 = 최대 30초 폴링
                        windowMs   = 5 * 60 * 1_000L,
                    )
                }
                if (confirmedOnTimeout) {
                    Log.i(TAG, "타임아웃 후 발송함 확인됨 → confirmed 처리: ${job.jobId}")
                    PollLogger.log("⏰ 타임아웃 — 발송함 확인됨, confirmed 처리: ${maskPhone(job.to)}")
                    Pair("confirmed", null)
                } else {
                    PollLogger.log("⏰ 타임아웃 — 발송함 미확인(30초 폴링), failed 처리: ${maskPhone(job.to)}")
                    Pair("failed", null)
                }
            }

            // ── 발송 완료 확인: ContentProvider 폴링으로 실제 전송 확인 ──
            val (finalStatus, finalSendType) = when (status) {
                "submitted" -> {
                    // A11y가 "submitted" 콜백 → 발송함 확인 (최대 30초 폴링)
                    val confirmed = withContext(Dispatchers.IO) {
                        SentMessageChecker.verifyInSentBox(
                            this@RcsPollingService, job.to, job.message
                        )
                    }
                    if (confirmed) {
                        PollLogger.log("✔️ 발송함 확인 완료: ${maskPhone(job.to)}")
                        Pair("confirmed", sendType)
                    } else {
                        Pair("submitted", sendType)
                    }
                }
                "failed" -> {
                    // ── A11y가 "failed" 콜백이어도 발송됐을 수 있음 ──────────────
                    // A11y는 UI 판단 기준 — 전송 완료 UI를 놓쳤거나 다이얼로그 감지 실패로
                    // "failed"를 반환해도 실제 메시지는 이미 전송되었을 수 있다.
                    // 즉시 failed 처리 대신 발송함을 최대 10초 폴링하여 최종 판단.
                    Log.w(TAG, "A11y 실패 콜백 — 발송함 재확인 중: ${job.jobId}")
                    PollLogger.log("⚠️ A11y 실패 콜백 — 발송함 폴링으로 재확인: ${maskPhone(job.to)}")
                    val sentDespiteFail = withContext(Dispatchers.IO) {
                        SentMessageChecker.verifyInSentBox(
                            this@RcsPollingService, job.to, job.message,
                            retries    = 5,
                            intervalMs = 2_000L,   // 5회 × 2초 = 최대 10초
                            windowMs   = 5 * 60 * 1_000L,
                        )
                    }
                    if (sentDespiteFail) {
                        Log.i(TAG, "A11y 실패 콜백이지만 발송함 확인됨 → confirmed: ${job.jobId}")
                        PollLogger.log("✔️ A11y 실패 콜백이지만 발송함 확인됨 → confirmed: ${maskPhone(job.to)}")
                        Pair("confirmed", sendType)
                    } else {
                        Pair("failed", sendType)
                    }
                }
                else -> Pair(status, sendType)
            }

            finishJob(job, finalStatus, finalSendType,
                if (finalStatus in listOf("sent", "submitted", "confirmed")) null else "발송 실패")

        } finally {
            releaseWakeLock()
        }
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

        // ★ dotname 경로 실패 시 재시도 허용:
        // processedDotnameIds에서 contentKey를 제거 → 다음 폴링 주기에 같은 job을
        // 다시 수신했을 때 재주입 가능. (DB에는 'failed'로 남아 있어 이력 추적 유지)
        if (!isSuccess && job.source == JobSource.DOTNAME) {
            processedDotnameIds.remove("${job.to}::${job.message}")
            Log.i(TAG, "실패 건 재시도 허용 (다음 폴링 주기): ${job.jobId}")
        }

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
            PollLogger.log("❌ 발송 실패: ${maskPhone(job.to)} — ${errorMessage ?: status} (다음 폴링 시 재시도)")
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
