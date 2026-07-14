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

/**
 * 삼성 채팅+(RCS) 앱 자동화 — Intent로 작성 화면을 연 후
 * AccessibilityService로 전송 버튼을 탐색해 클릭한다.
 *
 * 지원 앱:
 *   - com.samsung.android.chat  (채팅+ — RCS 우선, 주 타겟)
 *   - com.samsung.android.messaging (기본 삼성 메시지 — SMS 폴백)
 *   - com.google.android.apps.messaging (구글 메시지)
 *
 * 발송 흐름:
 *  1. RcsPollingService → sendMessage() 호출
 *  2. Intent(ACTION_SENDTO, smsto:<phone>)로 채팅+ 작성 화면 열기
 *     (채팅+에 명시적으로 setPackage 지정)
 *  3. typeWindowStateChanged 이벤트로 화면 전환 감지
 *  4. 메시지 입력 → 전송 버튼 탐색 → 클릭
 *  5. onResult 콜백으로 "submitted" / "failed" 보고
 *
 * View ID 전략 (3단계):
 *  1순위: 채팅+ 전용 resource-id
 *  2순위: 삼성 메시지 / 구글 메시지 resource-id
 *  3순위: content-desc 한/영, 클래스명 폴백
 */
class RcsSendAccessibilityService : AccessibilityService() {

    companion object {
        private const val TAG = "RcsA11y"

        // ── 패키지명 ──────────────────────────────────────────────
        const val PKG_CHAT_PLUS = "com.samsung.android.chat"        // 채팅+  ← 주 타겟
        const val PKG_SAMSUNG   = "com.samsung.android.messaging"    // 기본 삼성 메시지
        const val PKG_GOOGLE    = "com.google.android.apps.messaging"

        private val ALL_PKGS = setOf(PKG_CHAT_PLUS, PKG_SAMSUNG, PKG_GOOGLE)

        @Volatile var instance: RcsSendAccessibilityService? = null
            private set

        private const val SEND_TIMEOUT_MS  = 20_000L   // 채팅+ 초기 로딩이 느릴 수 있음
        private const val COMPOSE_WAIT_MS  =  1_500L
    }

    data class SendRequest(
        val jobId: String,
        val phone: String,
        val message: String,
        val onResult: (status: String, sendType: String?) -> Unit,
    )

    private var pending: SendRequest? = null
    private var state = State.IDLE
    private val handler = Handler(Looper.getMainLooper())
    private var timeoutRunnable: Runnable? = null
    private var lastPkg: String? = null     // 실제로 열린 앱 패키지

    enum class State { IDLE, WAITING_COMPOSE, COMPOSING, SENT }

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
            Log.w(TAG, "Already sending, ignoring: ${req.jobId}")
            return false
        }
        pending = req
        state = State.WAITING_COMPOSE
        openChatPlus(req.phone, req.message)

        timeoutRunnable = Runnable {
            if (state != State.IDLE && state != State.SENT) {
                Log.w(TAG, "Send timeout for job ${req.jobId}")
                finalize("failed", null, "Timeout: 전송 버튼을 찾지 못했습니다 (pkg=$lastPkg)")
            }
        }.also { handler.postDelayed(it, SEND_TIMEOUT_MS) }
        return true
    }

    // ────────────────────────────────────────────────────────────────
    // Intent — 채팅+를 명시적 타겟으로 열기
    // ────────────────────────────────────────────────────────────────
    private fun openChatPlus(phone: String, message: String) {
        // smsto: URI는 채팅+/삼성 메시지 양쪽에서 작동
        val uri = Uri.parse("smsto:${phone.replace("-", "").replace(" ", "")}")
        val intent = Intent(Intent.ACTION_SENDTO).apply {
            data = uri
            putExtra("sms_body", message)
            // 채팅+를 명시적으로 지정 — 기본 앱과 무관하게 Chat+ 열기
            setPackage(PKG_CHAT_PLUS)
            addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP)
        }
        try {
            startActivity(intent)
            Log.i(TAG, "Opened Chat+ for $phone")
        } catch (e: Exception) {
            // 채팅+가 없으면 기본 메시지 앱으로 폴백
            Log.w(TAG, "Chat+ not available, falling back: ${e.message}")
            val fallback = Intent(Intent.ACTION_SENDTO).apply {
                data = uri
                putExtra("sms_body", message)
                addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP)
            }
            try {
                startActivity(fallback)
                Log.i(TAG, "Opened default messaging app for $phone")
            } catch (e2: Exception) {
                Log.e(TAG, "Failed to open any messaging app: ${e2.message}")
                finalize("failed", null, "메시지 앱을 열 수 없습니다: ${e2.message}")
            }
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
                    handler.postDelayed({
                        tryCompose(root, pkg)
                        root.recycle()
                    }, COMPOSE_WAIT_MS)
                    state = State.COMPOSING
                    return
                }
            }
            State.COMPOSING -> {
                if (event.eventType == AccessibilityEvent.TYPE_WINDOW_CONTENT_CHANGED ||
                    event.eventType == AccessibilityEvent.TYPE_WINDOW_STATE_CHANGED) {
                    tryCompose(root, pkg)
                }
            }
            else -> {}
        }
        root.recycle()
    }

    private fun tryCompose(root: AccessibilityNodeInfo, pkg: String) {
        val req = pending ?: return

        // 1. 메시지 입력 필드 채우기
        val field = findMessageInput(root, pkg)
        if (field != null) {
            val cur = field.text?.toString() ?: ""
            if (cur != req.message) {
                val args = Bundle().apply {
                    putCharSequence(
                        AccessibilityNodeInfo.ACTION_ARGUMENT_SET_TEXT_CHARSEQUENCE,
                        req.message,
                    )
                }
                field.performAction(AccessibilityNodeInfo.ACTION_SET_TEXT, args)
                Log.d(TAG, "Message text set (pkg=$pkg)")
            }
        }

        // 2. 전송 버튼 탐색 및 클릭
        val btn = findSendButton(root, pkg)
        if (btn != null && btn.isEnabled) {
            btn.performAction(AccessibilityNodeInfo.ACTION_CLICK)
            Log.i(TAG, "Send button clicked (pkg=$pkg, job=${req.jobId})")
            state = State.SENT
            val sendType = if (pkg == PKG_CHAT_PLUS) "rcs" else detectSendType(root)
            handler.postDelayed({ finalize("submitted", sendType, null) }, 1_500)
        } else {
            Log.d(TAG, "Send button not found yet (pkg=$pkg), waiting for next event")
        }
    }

    // ────────────────────────────────────────────────────────────────
    // View 탐색 — 채팅+ 우선 3단계 폴백
    // ────────────────────────────────────────────────────────────────

    /**
     * 메시지 입력창 탐색.
     *
     * 채팅+(com.samsung.android.chat) View ID 후보:
     *   chatMessageInputField, messageInputView, chatInputMessage,
     *   input_message, compose_message_text, message_edit_text
     */
    private fun findMessageInput(root: AccessibilityNodeInfo, pkg: String): AccessibilityNodeInfo? {
        val chatPlusIds = listOf(
            "$PKG_CHAT_PLUS:id/chatMessageInputField",
            "$PKG_CHAT_PLUS:id/messageInputView",
            "$PKG_CHAT_PLUS:id/chatInputMessage",
            "$PKG_CHAT_PLUS:id/input_message",
            "$PKG_CHAT_PLUS:id/compose_message_text",
            "$PKG_CHAT_PLUS:id/message_edit_text",
            "$PKG_CHAT_PLUS:id/chatInputText",
            "$PKG_CHAT_PLUS:id/chat_input_text",
        )
        val samsungIds = listOf(
            "$PKG_SAMSUNG:id/message_edit_text",
            "$PKG_SAMSUNG:id/compose_message_text",
        )
        val googleIds = listOf(
            "$PKG_GOOGLE:id/compose_message_text",
        )

        val priorityList = when (pkg) {
            PKG_CHAT_PLUS -> chatPlusIds + samsungIds + googleIds
            PKG_SAMSUNG   -> samsungIds + chatPlusIds + googleIds
            else          -> googleIds + chatPlusIds + samsungIds
        }

        for (id in priorityList) {
            root.findAccessibilityNodeInfosByViewId(id)?.firstOrNull()?.let { return it }
        }

        // content-desc 기반
        for (desc in listOf("메시지 입력", "메시지를 입력하세요", "Message", "Text message")) {
            root.findAccessibilityNodeInfosByText(desc)?.firstOrNull {
                it.className?.contains("EditText") == true
            }?.let { return it }
        }

        // 클래스 폴백
        return findFirstEditText(root)
    }

    /**
     * 전송 버튼 탐색.
     *
     * 채팅+ 전송 버튼 View ID 후보:
     *   chatSendButton, send_button, sendButton, btn_send,
     *   chatMessageSendButton, input_send
     *
     * 채팅+ 특이사항:
     *   - 텍스트 미입력 상태: 마이크/음성 버튼
     *   - 텍스트 입력 후: 전송(화살표/체크) 버튼으로 교체됨
     *   - content-desc: "전송", "보내기", "Send"
     */
    private fun findSendButton(root: AccessibilityNodeInfo, pkg: String): AccessibilityNodeInfo? {
        val chatPlusIds = listOf(
            "$PKG_CHAT_PLUS:id/chatSendButton",
            "$PKG_CHAT_PLUS:id/send_button",
            "$PKG_CHAT_PLUS:id/sendButton",
            "$PKG_CHAT_PLUS:id/btn_send",
            "$PKG_CHAT_PLUS:id/chatMessageSendButton",
            "$PKG_CHAT_PLUS:id/input_send",
            "$PKG_CHAT_PLUS:id/chat_send_button",
            "$PKG_CHAT_PLUS:id/action_send",
        )
        val samsungIds = listOf(
            "$PKG_SAMSUNG:id/send_button_icon",
            "$PKG_SAMSUNG:id/send_button",
            "$PKG_SAMSUNG:id/button_send",
        )
        val googleIds = listOf(
            "$PKG_GOOGLE:id/send_message_button",
        )

        val priorityList = when (pkg) {
            PKG_CHAT_PLUS -> chatPlusIds + samsungIds + googleIds
            PKG_SAMSUNG   -> samsungIds + chatPlusIds + googleIds
            else          -> googleIds + chatPlusIds + samsungIds
        }

        for (id in priorityList) {
            root.findAccessibilityNodeInfosByViewId(id)
                ?.firstOrNull { it.isEnabled }
                ?.let { return it }
        }

        // content-desc 기반 (한/영)
        for (desc in listOf("전송", "보내기", "Send", "Send message", "메시지 전송")) {
            root.findAccessibilityNodeInfosByText(desc)?.firstOrNull {
                it.isEnabled && (
                    it.className?.contains("Button") == true ||
                    it.className?.contains("Image") == true ||
                    it.isClickable
                )
            }?.let { return it }
        }

        // 마지막 폴백: content-desc에 "전송" 포함된 clickable 노드
        return findByContentDescContains(root, listOf("전송", "Send"))
    }

    // ────────────────────────────────────────────────────────────────
    // 유틸리티
    // ────────────────────────────────────────────────────────────────

    private fun detectSendType(root: AccessibilityNodeInfo): String {
        val rcsIndicators = listOf("채팅+", "RCS", "Chat", "채팅")
        for (ind in rcsIndicators) {
            if (!root.findAccessibilityNodeInfosByText(ind).isNullOrEmpty()) return "rcs"
        }
        return "sms"
    }

    private fun findFirstEditText(root: AccessibilityNodeInfo): AccessibilityNodeInfo? {
        if (root.className?.toString()?.contains("EditText") == true) return root
        for (i in 0 until root.childCount) {
            val found = findFirstEditText(root.getChild(i) ?: continue)
            if (found != null) return found
        }
        return null
    }

    private fun findByContentDescContains(root: AccessibilityNodeInfo, keywords: List<String>): AccessibilityNodeInfo? {
        val desc = root.contentDescription?.toString() ?: ""
        if (root.isClickable && root.isEnabled && keywords.any { desc.contains(it, ignoreCase = true) }) {
            return root
        }
        for (i in 0 until root.childCount) {
            val found = findByContentDescContains(root.getChild(i) ?: continue, keywords)
            if (found != null) return found
        }
        return null
    }

    private fun finalize(status: String, sendType: String?, error: String?) {
        timeoutRunnable?.let { handler.removeCallbacks(it) }
        val req = pending
        pending = null
        state = State.IDLE
        lastPkg = null
        req?.onResult?.invoke(status, sendType)
        Log.i(TAG, "Finalized: status=$status sendType=$sendType error=$error job=${req?.jobId}")
    }

    override fun onInterrupt() {
        Log.w(TAG, "AccessibilityService interrupted")
        finalize("failed", null, "접근성 서비스 인터럽트")
    }
}
