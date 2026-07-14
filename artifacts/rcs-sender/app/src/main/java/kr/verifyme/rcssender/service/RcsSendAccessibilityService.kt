package kr.verifyme.rcssender.service

import android.accessibilityservice.AccessibilityService
import android.content.Intent
import android.net.Uri
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.util.Log
import android.view.accessibility.AccessibilityEvent
import android.view.accessibility.AccessibilityNodeInfo
import android.widget.Toast
import kr.verifyme.rcssender.WakeScreenActivity

class RcsSendAccessibilityService : AccessibilityService() {

    companion object {
        private const val TAG = "RcsA11y"

        const val PKG_SAMSUNG   = "com.samsung.android.messaging"
        const val PKG_CHAT_PLUS = "com.samsung.android.chat"
        const val PKG_GOOGLE    = "com.google.android.apps.messaging"

        private val ALL_PKGS = setOf(PKG_SAMSUNG, PKG_CHAT_PLUS, PKG_GOOGLE)

        @Volatile var instance: RcsSendAccessibilityService? = null
            private set

        private const val SEND_TIMEOUT_MS    = 25_000L
        private const val COMPOSE_WAIT_MS    =  1_500L
        private const val SEND_RETRY_INTERVAL =  500L
        private const val SEND_MAX_ATTEMPTS   =   15
    }

    data class SendRequest(
        val jobId: String,
        val phone: String,
        val message: String,
        val screenWasOff: Boolean = false,
        val onResult: (status: String, sendType: String?) -> Unit,
    )

    private var pending: SendRequest? = null
    private var state = State.IDLE
    private val handler = Handler(Looper.getMainLooper())
    private var timeoutRunnable: Runnable? = null
    private var lastPkg: String? = null
    private var textSetDone = false

    enum class State { IDLE, WAITING_COMPOSE, COMPOSING, SENT }

    // ────────────────────────────────────────────────────────────────
    // 디버그 Toast — 각 단계 진행 상황을 화면에 표시
    // ────────────────────────────────────────────────────────────────

    private fun toast(msg: String) {
        Log.i(TAG, "[TOAST] $msg")
        handler.post {
            Toast.makeText(applicationContext, msg, Toast.LENGTH_SHORT).show()
        }
    }

    // ────────────────────────────────────────────────────────────────
    // 공개 API
    // ────────────────────────────────────────────────────────────────

    override fun onServiceConnected() {
        super.onServiceConnected()
        instance = this
        Log.i(TAG, "AccessibilityService connected")
    }

    override fun onDestroy() {
        instance = null
        handler.removeCallbacksAndMessages(null)
        super.onDestroy()
    }

    fun sendMessage(req: SendRequest): Boolean {
        if (state != State.IDLE) {
            Log.w(TAG, "Busy — ignoring job ${req.jobId}")
            toast("⚠️ 이전 발송 진행 중 — 무시됨")
            return false
        }
        pending = req
        state = State.WAITING_COMPOSE
        textSetDone = false
        toast("📨 1단계: 메시지 앱 열기 (${req.phone})")
        openMessagingApp(req.phone, req.message)

        timeoutRunnable = Runnable {
            if (state != State.IDLE && state != State.SENT) {
                Log.w(TAG, "Send timeout: job=${req.jobId}, pkg=$lastPkg")
                toast("❌ 타임아웃 — 전송 버튼 탐색 실패")
                finalize("failed", null, "Timeout — 전송 버튼 탐색 실패 (pkg=$lastPkg)")
            }
        }.also { handler.postDelayed(it, SEND_TIMEOUT_MS) }
        return true
    }

    // ────────────────────────────────────────────────────────────────
    // Intent — 삼성 메시지 우선, 구형 Chat+ / 기본앱 순서 fallback
    // ────────────────────────────────────────────────────────────────

    private fun openMessagingApp(phone: String, body: String) {
        val cleanPhone = phone.replace(Regex("[^0-9+]"), "")
        val uri = Uri.parse("smsto:$cleanPhone")

        for (pkg in listOf(PKG_SAMSUNG, PKG_CHAT_PLUS)) {
            try {
                startActivity(Intent(Intent.ACTION_SENDTO).apply {
                    data = uri
                    putExtra("sms_body", body)
                    setPackage(pkg)
                    addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP)
                })
                Log.i(TAG, "Opened $pkg for $cleanPhone")
                toast("📱 앱 실행: $pkg")
                return
            } catch (e: Exception) {
                Log.w(TAG, "$pkg not available: ${e.message}")
            }
        }

        try {
            startActivity(Intent(Intent.ACTION_SENDTO).apply {
                data = uri
                putExtra("sms_body", body)
                addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP)
            })
            Log.i(TAG, "Opened default messaging app for $cleanPhone")
            toast("📱 기본 메시지 앱 실행")
        } catch (e: Exception) {
            Log.e(TAG, "No messaging app available: ${e.message}")
            toast("❌ 메시지 앱 없음: ${e.message}")
            finalize("failed", null, "메시지 앱 실행 불가: ${e.message}")
        }
    }

    // ────────────────────────────────────────────────────────────────
    // AccessibilityEvent 처리
    // ────────────────────────────────────────────────────────────────

    override fun onAccessibilityEvent(event: AccessibilityEvent) {
        if (state == State.IDLE || pending == null) return
        val pkg = event.packageName?.toString() ?: return
        if (pkg !in ALL_PKGS) return
        lastPkg = pkg

        val root = rootInActiveWindow ?: return

        when (state) {
            State.WAITING_COMPOSE -> {
                if (event.eventType == AccessibilityEvent.TYPE_WINDOW_STATE_CHANGED) {
                    state = State.COMPOSING
                    toast("🪟 2단계: 작성 화면 감지 — ${COMPOSE_WAIT_MS}ms 후 텍스트 입력")
                    handler.postDelayed({
                        val r = rootInActiveWindow ?: return@postDelayed
                        trySetText(r, pkg)
                        r.recycle()
                    }, COMPOSE_WAIT_MS)
                }
            }
            State.COMPOSING -> {
                if (!textSetDone &&
                    (event.eventType == AccessibilityEvent.TYPE_WINDOW_CONTENT_CHANGED ||
                     event.eventType == AccessibilityEvent.TYPE_WINDOW_STATE_CHANGED)) {
                    trySetText(root, pkg)
                }
            }
            else -> {}
        }
        root.recycle()
    }

    // ────────────────────────────────────────────────────────────────
    // Phase 1: 텍스트 입력 (1회만 실행)
    // ────────────────────────────────────────────────────────────────

    private fun trySetText(root: AccessibilityNodeInfo, pkg: String) {
        if (textSetDone) return
        val req = pending ?: return

        val field = findMessageInput(root, pkg)
        if (field == null) {
            Log.d(TAG, "Input field not found yet (pkg=$pkg)")
            toast("🔍 입력창 탐색 중... (pkg=$pkg)")
            return
        }

        field.performAction(
            AccessibilityNodeInfo.ACTION_SET_TEXT,
            Bundle().apply {
                putCharSequence(
                    AccessibilityNodeInfo.ACTION_ARGUMENT_SET_TEXT_CHARSEQUENCE,
                    req.message,
                )
            },
        )
        textSetDone = true
        Log.i(TAG, "Text set for job=${req.jobId} pkg=$pkg")
        toast("✏️ 3단계: 텍스트 입력 완료 — 버튼 탐색 시작")

        handler.postDelayed({ scheduleClickSend(0) }, 300L)
    }

    // ────────────────────────────────────────────────────────────────
    // Phase 2: 전송 버튼 클릭 (재시도 루프)
    // ────────────────────────────────────────────────────────────────

    private fun scheduleClickSend(attempt: Int) {
        if (state != State.COMPOSING || pending == null) return

        if (attempt >= SEND_MAX_ATTEMPTS) {
            Log.w(TAG, "Send button not found after $SEND_MAX_ATTEMPTS attempts")
            toast("❌ 전송 버튼 탐색 실패 (${SEND_MAX_ATTEMPTS}회 시도)")
            finalize("failed", null, "전송 버튼 탐색 실패 (${SEND_MAX_ATTEMPTS}회 시도, pkg=$lastPkg)")
            return
        }

        val root = rootInActiveWindow
        if (root == null) {
            Log.d(TAG, "No root window (attempt=$attempt), retrying")
            handler.postDelayed({ scheduleClickSend(attempt + 1) }, SEND_RETRY_INTERVAL)
            return
        }

        val pkg = lastPkg ?: root.packageName?.toString()
        if (pkg == null) {
            root.recycle()
            handler.postDelayed({ scheduleClickSend(attempt + 1) }, SEND_RETRY_INTERVAL)
            return
        }

        val btn = findSendButton(root, pkg)
        // isEnabled/isClickable을 root.recycle() 전에 확인 — recycle 후에는 자식 노드 속성이 무효화됨
        val btnEnabled   = btn?.isEnabled   == true
        val btnClickable = btn?.isClickable == true
        val btnReady     = btn != null && btnEnabled && btnClickable

        // 3회마다 Toast로 현재 상태 표시
        if (attempt % 3 == 0) {
            toast("🔍 4단계: 버튼 탐색 (${attempt + 1}/${SEND_MAX_ATTEMPTS}) found=${btn != null} enabled=$btnEnabled clickable=$btnClickable")
        }

        if (btnReady) {
            btn!!.performAction(AccessibilityNodeInfo.ACTION_CLICK)
            Log.i(TAG, "Send button clicked (attempt=$attempt) job=${pending?.jobId} pkg=$pkg")
            toast("🖱️ 5단계: 전송 버튼 클릭! (${attempt + 1}번째 시도)")
            state = State.SENT
            root.recycle()

            val freshRoot = rootInActiveWindow
            val sendType = if (freshRoot != null) {
                detectSendType(freshRoot, pkg).also { freshRoot.recycle() }
            } else {
                "sms"
            }

            handler.postDelayed({ finalize("submitted", sendType, null) }, 1_500L)
        } else {
            Log.d(TAG, "Send btn not ready (attempt=$attempt found=${btn != null} enabled=$btnEnabled clickable=$btnClickable) pkg=$pkg")
            root.recycle()
            handler.postDelayed({ scheduleClickSend(attempt + 1) }, SEND_RETRY_INTERVAL)
        }
    }

    // ────────────────────────────────────────────────────────────────
    // 메시지 입력창 탐색
    // ────────────────────────────────────────────────────────────────

    private fun findMessageInput(root: AccessibilityNodeInfo, pkg: String): AccessibilityNodeInfo? {
        val candidates = buildList {
            add("$PKG_SAMSUNG:id/message_edit_text")
            add("$PKG_SAMSUNG:id/compose_message_text")
            add("$PKG_SAMSUNG:id/message_input")
            add("$PKG_SAMSUNG:id/input_message")
            add("$PKG_SAMSUNG:id/chat_message_input")
            add("$PKG_SAMSUNG:id/composer_message_input")
            add("$PKG_CHAT_PLUS:id/chatMessageInputField")
            add("$PKG_CHAT_PLUS:id/messageInputView")
            add("$PKG_CHAT_PLUS:id/chatInputMessage")
            add("$PKG_CHAT_PLUS:id/message_edit_text")
            add("$PKG_GOOGLE:id/compose_message_text")
        }

        for (id in candidates) {
            root.findAccessibilityNodeInfosByViewId(id)?.firstOrNull()?.let { return it }
        }

        for (hint in listOf("메시지 입력", "메시지를 입력하세요", "Text message", "Message")) {
            root.findAccessibilityNodeInfosByText(hint)
                ?.firstOrNull { it.className?.contains("EditText") == true }
                ?.let { return it }
        }

        return findFirstByClass(root, "EditText")
    }

    // ────────────────────────────────────────────────────────────────
    // 전송 버튼 탐색
    // ────────────────────────────────────────────────────────────────

    private fun findSendButton(root: AccessibilityNodeInfo, pkg: String): AccessibilityNodeInfo? {
        val candidates = buildList {
            // send_button(clickable=true)을 send_button_icon(clickable=false)보다 앞에 배치
            add("$PKG_SAMSUNG:id/send_button")
            add("$PKG_SAMSUNG:id/send_button_icon")
            add("$PKG_SAMSUNG:id/button_send")
            add("$PKG_SAMSUNG:id/action_send")
            add("$PKG_SAMSUNG:id/action_send_message")
            add("$PKG_SAMSUNG:id/compose_send_button")
            add("$PKG_SAMSUNG:id/editor_send_button")
            add("$PKG_SAMSUNG:id/chat_send_button")
            add("$PKG_SAMSUNG:id/record_button1")
            add("$PKG_CHAT_PLUS:id/chatSendButton")
            add("$PKG_CHAT_PLUS:id/send_button")
            add("$PKG_CHAT_PLUS:id/sendButton")
            add("$PKG_CHAT_PLUS:id/btn_send")
            add("$PKG_CHAT_PLUS:id/chatMessageSendButton")
            add("$PKG_CHAT_PLUS:id/input_send")
            add("$PKG_GOOGLE:id/send_message_button")
        }

        for (id in candidates) {
            root.findAccessibilityNodeInfosByViewId(id)
                ?.firstOrNull { node ->
                    val desc = node.contentDescription?.toString() ?: ""
                    val isVoice = desc.contains("음성") || desc.contains("voice", ignoreCase = true)
                    node.isEnabled && node.isClickable && !isVoice
                }
                ?.let { return it }
        }

        // content-desc 텍스트 기반 (완전 일치)
        for (desc in listOf("전송", "보내기", "Send message", "메시지 전송", "Send")) {
            root.findAccessibilityNodeInfosByText(desc)
                ?.firstOrNull { it.isEnabled && it.isClickable }
                ?.let { return it }
        }

        // content-desc 부분 일치 (재귀, 음성 메시지 제외)
        return findByContentDescContains(
            root,
            keywords = listOf("전송", "보내기", "Send"),
            exclude  = listOf("안 됨", "failed", "음성", "voice"),
        )
    }

    // ────────────────────────────────────────────────────────────────
    // RCS vs SMS 판별
    // ────────────────────────────────────────────────────────────────

    private fun detectSendType(root: AccessibilityNodeInfo, pkg: String): String {
        if (pkg == PKG_CHAT_PLUS) return "rcs"

        val rcsIds = listOf(
            "$PKG_SAMSUNG:id/composer_toolbar_rcs_icon",
            "$PKG_SAMSUNG:id/list_rcs_chat_badge",
            "$PKG_SAMSUNG:id/rcs_chat_badge",
            "$PKG_SAMSUNG:id/chat_badge",
        )
        for (id in rcsIds) {
            if (!root.findAccessibilityNodeInfosByViewId(id).isNullOrEmpty()) return "rcs"
        }

        val rcsTexts = listOf("채팅 플러스", "채팅+", "Chat+", "RCS")
        for (text in rcsTexts) {
            if (!root.findAccessibilityNodeInfosByText(text).isNullOrEmpty()) return "rcs"
        }

        return "sms"
    }

    // ────────────────────────────────────────────────────────────────
    // 유틸리티
    // ────────────────────────────────────────────────────────────────

    private fun findFirstByClass(root: AccessibilityNodeInfo, classNameFragment: String): AccessibilityNodeInfo? {
        if (root.className?.contains(classNameFragment) == true) return root
        for (i in 0 until root.childCount) {
            val found = findFirstByClass(root.getChild(i) ?: continue, classNameFragment)
            if (found != null) return found
        }
        return null
    }

    private fun findByContentDescContains(
        root: AccessibilityNodeInfo,
        keywords: List<String>,
        exclude: List<String> = emptyList(),
    ): AccessibilityNodeInfo? {
        val desc = root.contentDescription?.toString() ?: ""
        if (root.isClickable && root.isEnabled &&
            keywords.any { desc.contains(it, ignoreCase = true) } &&
            exclude.none { desc.contains(it, ignoreCase = true) }
        ) return root

        for (i in 0 until root.childCount) {
            val found = findByContentDescContains(root.getChild(i) ?: continue, keywords, exclude)
            if (found != null) return found
        }
        return null
    }

    private fun finalize(status: String, sendType: String?, error: String?) {
        timeoutRunnable?.let { handler.removeCallbacks(it) }
        handler.removeCallbacksAndMessages("sendRetry")
        val req = pending
        pending = null
        state = State.IDLE
        lastPkg = null
        textSetDone = false

        val resultMsg = if (status == "submitted") "✅ 발송 완료! ($sendType)" else "❌ 실패: $error"
        toast(resultMsg)

        if (req?.screenWasOff == true) {
            handler.postDelayed({
                try { performGlobalAction(GLOBAL_ACTION_HOME) } catch (_: Exception) {}
                handler.postDelayed({ WakeScreenActivity.finishWake() }, 500L)
            }, 800L)
        } else {
            WakeScreenActivity.finishWake()
        }

        req?.onResult?.invoke(status, sendType)
        Log.i(TAG, "Finalized: status=$status sendType=$sendType error=$error job=${req?.jobId}")
    }

    override fun onInterrupt() {
        Log.w(TAG, "AccessibilityService interrupted")
        toast("⚠️ 접근성 서비스 인터럽트")
        finalize("failed", null, "접근성 서비스 인터럽트")
    }
}
