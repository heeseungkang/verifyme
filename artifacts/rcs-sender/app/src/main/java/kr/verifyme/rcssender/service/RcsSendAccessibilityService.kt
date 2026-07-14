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
 * Samsung Messages(삼성 메시지) 자동화 — Intent로 작성 화면을 연 후
 * AccessibilityService로 입력창 채우기 → 전송 버튼 클릭.
 *
 * 지원 패키지 (우선순위 순):
 *   1. com.samsung.android.messaging  — 삼성 메시지 (SMS + RCS/채팅+ 통합)
 *   2. com.samsung.android.chat       — 구형 채팅+ 단독 앱 (fallback)
 *   3. com.google.android.apps.messaging
 *
 * UI dump(compose_ui_1784056999395.xml)로 확인된 사항:
 *   - 패키지: com.samsung.android.messaging
 *   - RCS 지원: list_rcs_chat_badge ID 존재 확인
 *   - sendType 판별: 대화창에 "채팅+" / RCS 뱃지 여부로 구분
 *
 * 발송 흐름:
 *  1. RcsPollingService.sendMessage() 호출
 *  2. smsto: Intent → com.samsung.android.messaging 명시 실행
 *  3. TYPE_WINDOW_STATE_CHANGED 감지 → 1.5s 대기 후 UI 탐색 시작
 *  4. 입력창(message_edit_text) 텍스트 설정
 *  5. 전송버튼(send_button_icon) 클릭
 *  6. onResult("submitted" / "failed", sendType) 콜백
 */
class RcsSendAccessibilityService : AccessibilityService() {

    companion object {
        private const val TAG = "RcsA11y"

        // ── 패키지명 ──────────────────────────────────────────────────
        // com.samsung.android.messaging = 삼성 메시지 앱 (SMS + RCS 통합 주 타겟)
        const val PKG_SAMSUNG   = "com.samsung.android.messaging"
        const val PKG_CHAT_PLUS = "com.samsung.android.chat"        // 구형 단독 채팅+ (fallback)
        const val PKG_GOOGLE    = "com.google.android.apps.messaging"

        private val ALL_PKGS = setOf(PKG_SAMSUNG, PKG_CHAT_PLUS, PKG_GOOGLE)

        @Volatile var instance: RcsSendAccessibilityService? = null
            private set

        private const val SEND_TIMEOUT_MS = 20_000L
        private const val COMPOSE_WAIT_MS =  1_500L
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
    private var lastPkg: String? = null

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

        // 1순위: 삼성 메시지 (RCS/채팅+ 통합 앱)
        val pkgOrder = listOf(PKG_SAMSUNG, PKG_CHAT_PLUS)

        for (pkg in pkgOrder) {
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

        // 최종 fallback: 기본 메시지 앱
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
                    // 화면 렌더링 완료 대기 후 UI 탐색
                    handler.postDelayed({
                        tryCompose(root, pkg)
                        root.recycle()
                    }, COMPOSE_WAIT_MS)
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

        // Step 1: 입력창 텍스트 설정
        val field = findMessageInput(root, pkg)
        if (field != null) {
            val current = field.text?.toString() ?: ""
            if (current != req.message) {
                field.performAction(
                    AccessibilityNodeInfo.ACTION_SET_TEXT,
                    Bundle().apply {
                        putCharSequence(
                            AccessibilityNodeInfo.ACTION_ARGUMENT_SET_TEXT_CHARSEQUENCE,
                            req.message,
                        )
                    },
                )
                Log.d(TAG, "Input text set (pkg=$pkg)")
            }
        } else {
            Log.d(TAG, "Input field not found yet (pkg=$pkg)")
        }

        // Step 2: 전송 버튼 탐색 및 클릭
        val btn = findSendButton(root, pkg)
        if (btn != null && btn.isEnabled) {
            btn.performAction(AccessibilityNodeInfo.ACTION_CLICK)
            Log.i(TAG, "Send button clicked — job=${req.jobId}, pkg=$pkg")
            state = State.SENT
            val sendType = detectSendType(root, pkg)
            handler.postDelayed({ finalize("submitted", sendType, null) }, 1_500)
        } else {
            Log.d(TAG, "Send button not found/disabled yet (pkg=$pkg)")
        }
    }

    // ────────────────────────────────────────────────────────────────
    // 메시지 입력창 탐색
    //
    // 삼성 메시지 표준 ID (최우선):
    //   message_edit_text   — One UI 4~6 전 버전에서 확인된 ID
    //   compose_message_text — 일부 버전
    // ────────────────────────────────────────────────────────────────

    private fun findMessageInput(root: AccessibilityNodeInfo, pkg: String): AccessibilityNodeInfo? {
        val candidates = buildList {
            // ★ UI dump(compose_ui2) 실측 확인 ID
            add("$PKG_SAMSUNG:id/message_edit_text")         // EditText, bounds[445,1204][928,1296] ← 확정
            // 기타 삼성 버전 후보
            add("$PKG_SAMSUNG:id/compose_message_text")
            add("$PKG_SAMSUNG:id/message_input")
            add("$PKG_SAMSUNG:id/input_message")
            add("$PKG_SAMSUNG:id/chat_message_input")
            // 구형 Chat+ 단독 앱
            add("$PKG_CHAT_PLUS:id/chatMessageInputField")
            add("$PKG_CHAT_PLUS:id/messageInputView")
            add("$PKG_CHAT_PLUS:id/chatInputMessage")
            add("$PKG_CHAT_PLUS:id/message_edit_text")
            // 구글 메시지
            add("$PKG_GOOGLE:id/compose_message_text")
        }

        for (id in candidates) {
            root.findAccessibilityNodeInfosByViewId(id)?.firstOrNull()?.let { return it }
        }

        // content-desc / hint 텍스트 기반
        for (hint in listOf("메시지 입력", "메시지를 입력하세요", "Text message", "Message")) {
            root.findAccessibilityNodeInfosByText(hint)
                ?.firstOrNull { it.className?.contains("EditText") == true }
                ?.let { return it }
        }

        // 마지막 폴백: 화면 내 첫 EditText
        return findFirstByClass(root, "EditText")
    }

    // ────────────────────────────────────────────────────────────────
    // 전송 버튼 탐색
    //
    // UI dump(compose_ui2) 실측 분석:
    //   - 텍스트 미입력 시: record_button1 (음성 메시지, 마이크 아이콘)
    //                        bounds=[945,1197][1052,1304]
    //   - 텍스트 입력 후:  전송 버튼으로 교체됨 (Samsung Messages 표준 동작)
    //
    // 전송 버튼 ID 우선순위:
    //   1. send_button_icon  — Samsung Messages 전송 버튼 표준 ID
    //   2. record_button1    — 텍스트 입력 시 같은 뷰가 전송 버튼으로 전환될 수 있음
    //   3. send_button / button_send — 버전별 대안
    //   4. content-desc "전송" 포함 — 최종 폴백
    // ────────────────────────────────────────────────────────────────

    private fun findSendButton(root: AccessibilityNodeInfo, pkg: String): AccessibilityNodeInfo? {
        val candidates = buildList {
            // ★ 삼성 메시지 전송 버튼 (텍스트 입력 시 나타남)
            add("$PKG_SAMSUNG:id/send_button_icon")          // 표준 전송 버튼 ID
            add("$PKG_SAMSUNG:id/record_button1")            // 음성→전송 전환 버튼 (dump 실측)
            add("$PKG_SAMSUNG:id/send_button")
            add("$PKG_SAMSUNG:id/button_send")
            add("$PKG_SAMSUNG:id/action_send")
            add("$PKG_SAMSUNG:id/editor_send_button")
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
                    // record_button1 은 음성 메시지일 때 content-desc="음성 메시지" 이므로
                    // 전송 버튼으로 전환된 경우만 선택
                    val desc = node.contentDescription?.toString() ?: ""
                    val isVoice = desc.contains("음성") || desc.contains("voice", ignoreCase = true)
                    node.isEnabled && !isVoice
                }
                ?.let { return it }
        }

        // content-desc 기반 (한/영) — "전송 안 됨" 뱃지는 제외
        for (desc in listOf("전송", "보내기", "Send message", "메시지 전송")) {
            root.findAccessibilityNodeInfosByText(desc)
                ?.firstOrNull { it.isEnabled && it.isClickable }
                ?.let { return it }
        }

        // content-desc 포함 검색 (부분 일치, "안 됨" 제외)
        return findByContentDescContains(root, listOf("전송", "Send"), exclude = listOf("안 됨", "failed"))
    }

    // ────────────────────────────────────────────────────────────────
    // RCS vs SMS 판별
    //
    // UI dump(compose_ui2) 실측 확인:
    //   - composer_toolbar_rcs_icon  ← RCS 전용 아이콘 (확정)
    //   - content-desc "채팅 플러스 사용자..."  ← RCS 대화 상대 표시
    // ────────────────────────────────────────────────────────────────

    private fun detectSendType(root: AccessibilityNodeInfo, pkg: String): String {
        if (pkg == PKG_CHAT_PLUS) return "rcs"

        // ★ 실측 확인된 RCS 감지 ID
        val rcsIds = listOf(
            "$PKG_SAMSUNG:id/composer_toolbar_rcs_icon",  // dump에서 확인된 RCS 아이콘
            "$PKG_SAMSUNG:id/list_rcs_chat_badge",
            "$PKG_SAMSUNG:id/rcs_chat_badge",
            "$PKG_SAMSUNG:id/chat_badge",
        )
        for (id in rcsIds) {
            if (!root.findAccessibilityNodeInfosByViewId(id).isNullOrEmpty()) return "rcs"
        }

        // content-desc 기반 (dump에서 "채팅 플러스 사용자..." 확인)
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
