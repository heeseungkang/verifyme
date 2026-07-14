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
 * 삼성 메시지 앱 자동화 — Intent로 작성 화면을 연 후
 * AccessibilityService로 전송 버튼을 탐색해 클릭한다.
 *
 * 발송 흐름:
 *  1. RcsPollingService가 sendMessage() 호출
 *  2. Intent.ACTION_SENDTO로 삼성 메시지 앱 작성 화면 열기 (수신번호 + 본문 채움)
 *  3. typeWindowStateChanged 이벤트로 화면 전환 감지
 *  4. EditText 확인 → 본문 입력 → 전송 버튼 탐색 → 클릭
 *  5. 결과 콜백(onResult)으로 "submitted" 또는 "failed" 보고
 *
 * 주의사항:
 *  - 삼성 One UI 버전·메시지 앱 업데이트에 따라 View ID가 바뀔 수 있음
 *  - 3중 탐색(ViewId → ContentDescription → 텍스트/클래스)으로 방어
 *  - 발송 중 화면이 전면으로 올라옴 — 전용 공단말기 권장
 */
class RcsSendAccessibilityService : AccessibilityService() {

    companion object {
        private const val TAG = "RcsA11y"
        const val PKG_SAMSUNG = "com.samsung.android.messaging"
        const val PKG_GOOGLE  = "com.google.android.apps.messaging"

        /** 현재 서비스 싱글턴 (RcsPollingService가 직접 호출) */
        @Volatile var instance: RcsSendAccessibilityService? = null
            private set

        private const val SEND_TIMEOUT_MS = 15_000L
        private const val COMPOSE_WAIT_MS = 2_000L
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

    /** RcsPollingService가 호출 — 이미 pending이면 false 반환 */
    fun sendMessage(req: SendRequest): Boolean {
        if (state != State.IDLE) {
            Log.w(TAG, "Already sending, ignoring: ${req.jobId}")
            return false
        }
        pending = req
        state = State.WAITING_COMPOSE
        openMessagingApp(req.phone, req.message)

        // 타임아웃: SEND_TIMEOUT_MS 내에 결과 없으면 failed
        timeoutRunnable = Runnable {
            if (state != State.IDLE && state != State.SENT) {
                Log.w(TAG, "Send timeout for job ${req.jobId}")
                finalize("failed", null, "Timeout: 전송 버튼을 찾지 못했습니다")
            }
        }.also { handler.postDelayed(it, SEND_TIMEOUT_MS) }
        return true
    }

    /** smsto: Intent로 삼성 메시지 앱 작성 화면 열기 */
    private fun openMessagingApp(phone: String, message: String) {
        try {
            val intent = Intent(Intent.ACTION_SENDTO).apply {
                data = Uri.parse("smsto:$phone")
                putExtra("sms_body", message)
                addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP)
            }
            startActivity(intent)
            Log.i(TAG, "Messaging app intent sent for $phone")
        } catch (e: Exception) {
            Log.e(TAG, "Failed to open messaging app: ${e.message}")
            finalize("failed", null, "메시지 앱을 열 수 없습니다: ${e.message}")
        }
    }

    override fun onAccessibilityEvent(event: AccessibilityEvent) {
        if (state == State.IDLE || pending == null) return

        val pkg = event.packageName?.toString() ?: return
        if (pkg != PKG_SAMSUNG && pkg != PKG_GOOGLE) return

        val root = rootInActiveWindow ?: return

        when (state) {
            State.WAITING_COMPOSE -> {
                if (event.eventType == AccessibilityEvent.TYPE_WINDOW_STATE_CHANGED) {
                    // 작성 화면 전환 감지 후 약간 대기 (UI 렌더링)
                    handler.postDelayed({ tryCompose(root) }, COMPOSE_WAIT_MS)
                    state = State.COMPOSING
                }
            }
            State.COMPOSING -> {
                if (event.eventType == AccessibilityEvent.TYPE_WINDOW_CONTENT_CHANGED) {
                    tryCompose(root)
                }
            }
            else -> {}
        }
        root.recycle()
    }

    private fun tryCompose(root: AccessibilityNodeInfo) {
        val req = pending ?: return

        // 1. 메시지 입력 필드 채우기
        val messageField = findMessageInput(root)
        if (messageField != null && messageField.text?.toString() != req.message) {
            val args = Bundle().apply {
                putCharSequence(AccessibilityNodeInfo.ACTION_ARGUMENT_SET_TEXT_CHARSEQUENCE, req.message)
            }
            messageField.performAction(AccessibilityNodeInfo.ACTION_SET_TEXT, args)
            Log.d(TAG, "Message text set")
        }

        // 2. 전송 버튼 탐색 및 클릭
        val sendBtn = findSendButton(root)
        if (sendBtn != null && sendBtn.isEnabled) {
            sendBtn.performAction(AccessibilityNodeInfo.ACTION_CLICK)
            Log.i(TAG, "Send button clicked for job ${req.jobId}")
            state = State.SENT
            // submitted 보고 (UI상 확인만; confirmed는 별도 NotificationListener로 가능)
            handler.postDelayed({ finalize("submitted", detectSendType(root), null) }, 1_500)
        } else {
            Log.d(TAG, "Send button not found yet, will retry on next event")
        }
    }

    /** 메시지 입력 필드 탐색 — 3중 방어 */
    private fun findMessageInput(root: AccessibilityNodeInfo): AccessibilityNodeInfo? {
        val ids = listOf(
            "$PKG_SAMSUNG:id/message_edit_text",
            "$PKG_SAMSUNG:id/compose_message_text",
            "$PKG_GOOGLE:id/compose_message_text",
        )
        for (id in ids) {
            root.findAccessibilityNodeInfosByViewId(id)?.firstOrNull()?.let { return it }
        }
        // 클래스 기반 폴백
        return findFirstByClass(root, "android.widget.EditText")
    }

    /** 전송 버튼 탐색 — ViewId → ContentDescription → 클래스+위치 */
    private fun findSendButton(root: AccessibilityNodeInfo): AccessibilityNodeInfo? {
        val ids = listOf(
            "$PKG_SAMSUNG:id/send_button_icon",
            "$PKG_SAMSUNG:id/send_button",
            "$PKG_SAMSUNG:id/button_send",
            "$PKG_GOOGLE:id/send_message_button",
        )
        for (id in ids) {
            root.findAccessibilityNodeInfosByViewId(id)?.firstOrNull { it.isEnabled }?.let { return it }
        }
        // ContentDescription 기반
        for (desc in listOf("전송", "Send", "보내기", "Send message")) {
            root.findAccessibilityNodeInfosByText(desc)?.firstOrNull {
                it.isEnabled && (it.className?.contains("Button") == true || it.className?.contains("Image") == true)
            }?.let { return it }
        }
        return null
    }

    private fun detectSendType(root: AccessibilityNodeInfo): String? {
        // "채팅+" 또는 "RCS" 텍스트가 UI에 있으면 rcs, 없으면 unknown
        val rcsIndicators = listOf("채팅+", "RCS", "Chat")
        for (indicator in rcsIndicators) {
            if (!root.findAccessibilityNodeInfosByText(indicator).isNullOrEmpty()) return "rcs"
        }
        return "unknown"
    }

    private fun findFirstByClass(root: AccessibilityNodeInfo, className: String): AccessibilityNodeInfo? {
        if (root.className?.toString() == className) return root
        for (i in 0 until root.childCount) {
            val child = root.getChild(i) ?: continue
            val found = findFirstByClass(child, className)
            if (found != null) return found
        }
        return null
    }

    private fun finalize(status: String, sendType: String?, error: String?) {
        timeoutRunnable?.let { handler.removeCallbacks(it) }
        val req = pending
        pending = null
        state = State.IDLE
        req?.onResult?.invoke(status, sendType)
        Log.i(TAG, "Send finalized: status=$status sendType=$sendType error=$error job=${req?.jobId}")
    }

    override fun onInterrupt() {
        Log.w(TAG, "AccessibilityService interrupted")
        finalize("failed", null, "접근성 서비스 인터럽트")
    }
}
