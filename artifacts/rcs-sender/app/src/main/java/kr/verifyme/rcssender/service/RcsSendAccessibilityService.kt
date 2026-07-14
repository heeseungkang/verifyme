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
import kr.verifyme.rcssender.WakeScreenActivity

/**
 * Samsung Messages(삼성 메시지) 자동화 — Intent로 작성 화면을 연 후
 * AccessibilityService로 입력창 채우기 → 전송 버튼 클릭.
 *
 * 핵심 수정 (One UI 8.5 / Android 16):
 *   - textSetDone 플래그 도입: Samsung 커스텀 EditText는 ACTION_SET_TEXT 후에도
 *     field.text가 ""를 반환하는 경우가 있어 "텍스트 미설정" 판단이 계속 반복됨.
 *     → 플래그로 "한 번 설정함"을 기록해 전송 버튼 단계로 진입.
 *   - scheduleClickSend(): 텍스트 설정 후 Samsung Messages UI 업데이트를 기다리며
 *     500ms 간격으로 최대 15회(7.5초) 전송 버튼을 재시도.
 *   - wakeScreen 완료 후 HOME 복귀: 화면이 꺼진 상태에서 발송 시 완료 후 홈으로.
 */
class RcsSendAccessibilityService : AccessibilityService() {

    companion object {
        private const val TAG = "RcsA11y"

        const val PKG_SAMSUNG   = "com.samsung.android.messaging"
        const val PKG_CHAT_PLUS = "com.samsung.android.chat"
        const val PKG_GOOGLE    = "com.google.android.apps.messaging"

        private val ALL_PKGS = setOf(PKG_SAMSUNG, PKG_CHAT_PLUS, PKG_GOOGLE)

        @Volatile var instance: RcsSendAccessibilityService? = null
            private set

        private const val SEND_TIMEOUT_MS   = 25_000L
        private const val COMPOSE_WAIT_MS   =  1_500L
        private const val SEND_RETRY_INTERVAL = 500L
        private const val SEND_MAX_ATTEMPTS   = 15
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

    /** ACTION_SET_TEXT를 한 번 수행했음을 기록 — field.text 반환값과 무관 */
    private var textSetDone = false

    enum class State { IDLE, WAITING_COMPOSE, COMPOSING, SENT }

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
            return false
        }
        pending = req
        state = State.WAITING_COMPOSE
        textSetDone = false
        openMessagingApp(req.phone, req.message)

        timeoutRunnable = Runnable {
            if (state != State.IDLE && state != State.SENT) {
                Log.w(TAG, "Send timeout: job=${req.jobId}, pkg=$lastPkg")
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
        } catch (e: Exception) {
            Log.e(TAG, "No messaging app available: ${e.message}")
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
                    handler.postDelayed({
                        val r = rootInActiveWindow ?: return@postDelayed
                        trySetText(r, pkg)
                        r.recycle()
                    }, COMPOSE_WAIT_MS)
                }
            }
            State.COMPOSING -> {
                // 텍스트가 아직 안 설정됐을 때만 이벤트마다 재시도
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
        Log.i(TAG, "Text set for job=${req.jobId} pkg=$pkg — scheduling send button retry loop")

        // Phase 2: 전송 버튼 클릭 재시도 루프 시작
        // ACTION_SET_TEXT 후 Samsung Messages UI 업데이트(버튼 활성화)까지 지연이 있으므로
        // 500ms 간격으로 최대 15회 재시도
        handler.postDelayed({ scheduleClickSend(0) }, 300L)
    }

    // ────────────────────────────────────────────────────────────────
    // Phase 2: 전송 버튼 클릭 (재시도 루프)
    // ────────────────────────────────────────────────────────────────

    private fun scheduleClickSend(attempt: Int) {
        if (state != State.COMPOSING || pending == null) return

        if (attempt >= SEND_MAX_ATTEMPTS) {
            Log.w(TAG, "Send button not found after $SEND_MAX_ATTEMPTS attempts — failing")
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
        val btnReady = btn != null && btn.isEnabled && btn.isClickable

        if (btnReady) {
            btn!!.performAction(AccessibilityNodeInfo.ACTION_CLICK)
            Log.i(TAG, "Send button clicked (attempt=$attempt) job=${pending?.jobId} pkg=$pkg")
            state = State.SENT
            root.recycle()

            // sendType 감지 — 신선한 root로
            val freshRoot = rootInActiveWindow
            val sendType = if (freshRoot != null) {
                detectSendType(freshRoot, pkg).also { freshRoot.recycle() }
            } else {
                "sms"
            }

            handler.postDelayed({ finalize("submitted", sendType, null) }, 1_500L)
        } else {
            Log.d(TAG, "Send btn not ready (attempt=$attempt found=${btn != null}) pkg=$pkg")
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
    // 전송 버튼 탐색 (One UI 8.5 / Android 16 대응 ID 추가)
    //
    // 탐색 전략:
    //   1. 알려진 ID 목록 순서대로 시도
    //   2. content-desc "전송"/"보내기"/"Send" 텍스트 매칭
    //   3. 재귀 content-desc 부분 매칭 (음성 메시지 제외)
    // ────────────────────────────────────────────────────────────────

    private fun findSendButton(root: AccessibilityNodeInfo, pkg: String): AccessibilityNodeInfo? {
        val candidates = buildList {
            // One UI 4~8 삼성 메시지 전송 버튼 ID 후보
            // send_button(clickable=true)을 send_button_icon(clickable=false)보다 앞에 배치
            add("$PKG_SAMSUNG:id/send_button")
            add("$PKG_SAMSUNG:id/send_button_icon")
            add("$PKG_SAMSUNG:id/button_send")
            add("$PKG_SAMSUNG:id/action_send")
            add("$PKG_SAMSUNG:id/action_send_message")
            add("$PKG_SAMSUNG:id/compose_send_button")
            add("$PKG_SAMSUNG:id/editor_send_button")
            add("$PKG_SAMSUNG:id/chat_send_button")
            // record_button1 — 텍스트 입력 시 전송 버튼으로 전환되는 뷰
            add("$PKG_SAMSUNG:id/record_button1")
            // 구형 Chat+ 단독 앱
            add("$PKG_CHAT_PLUS:id/chatSendButton")
            add("$PKG_CHAT_PLUS:id/send_button")
            add("$PKG_CHAT_PLUS:id/sendButton")
            add("$PKG_CHAT_PLUS:id/btn_send")
            add("$PKG_CHAT_PLUS:id/chatMessageSendButton")
            add("$PKG_CHAT_PLUS:id/input_send")
            // 구글 메시지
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
        handler.removeCallbacksAndMessages("sendRetry")  // 진행 중인 재시도 취소
        val req = pending
        pending = null
        state = State.IDLE
        lastPkg = null
        textSetDone = false

        // 화면이 꺼진 상태에서 실행된 경우 홈으로 복귀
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
        finalize("failed", null, "접근성 서비스 인터럽트")
    }
}
