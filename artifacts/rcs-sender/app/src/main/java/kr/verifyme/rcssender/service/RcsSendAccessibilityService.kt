package kr.verifyme.rcssender.service

import android.accessibilityservice.AccessibilityService
import android.accessibilityservice.GestureDescription
import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.content.Intent
import android.graphics.Path
import android.graphics.Rect
import android.net.Uri
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.util.Log
import android.view.accessibility.AccessibilityEvent
import android.view.accessibility.AccessibilityNodeInfo
import android.widget.Toast
import kr.verifyme.rcssender.WakeScreenActivity

/**
 * Samsung Messages(삼성 메시지) 자동화 — Intent로 작성 화면을 연 후
 * AccessibilityService로 입력창 채우기 → 전송 버튼 클릭.
 *
 * 텍스트 입력: 클립보드 복사 + ACTION_PASTE (키보드 입력처럼 인식 → 발송 버튼 활성화)
 * 버튼 클릭: GestureDescription 좌표 터치 우선, ACTION_CLICK 폴백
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
    // 디버그 Toast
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
        toast("📨 1단계: 메시지 앱 열기")
        openMessagingApp(req.phone, req.message)

        timeoutRunnable = Runnable {
            if (state != State.IDLE && state != State.SENT) {
                Log.w(TAG, "Send timeout: job=${req.jobId}, pkg=$lastPkg")
                toast("❌ 타임아웃 — 전송 버튼 탐색 실패")
                finalize("failed", null, "Timeout (pkg=$lastPkg)")
            }
        }.also { handler.postDelayed(it, SEND_TIMEOUT_MS) }
        return true
    }

    // ────────────────────────────────────────────────────────────────
    // Intent — 삼성 메시지 우선, Chat+ / 기본앱 순서 fallback
    // ────────────────────────────────────────────────────────────────

    private fun openMessagingApp(phone: String, body: String) {
        val cleanPhone = phone.replace(Regex("[^0-9+]"), "")
        val uri = Uri.parse("smsto:$cleanPhone")

        for (pkg in listOf(PKG_SAMSUNG, PKG_CHAT_PLUS)) {
            try {
                startActivity(Intent(Intent.ACTION_SENDTO).apply {
                    data = uri
                    // sms_body는 힌트용 — 실제 입력은 클립보드+붙여넣기로 처리
                    putExtra("sms_body", body)
                    setPackage(pkg)
                    addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP)
                })
                Log.i(TAG, "Opened $pkg for $cleanPhone")
                toast("📱 앱 실행 성공")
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
            toast("❌ 메시지 앱 없음")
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
                    toast("🪟 2단계: 작성 화면 감지")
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
    // Phase 1: 텍스트 입력 — 클립보드 복사 후 붙여넣기
    //
    // ACTION_SET_TEXT는 Samsung 커스텀 EditText에서 발송 버튼을
    // 활성화하지 않는 경우가 있음. 클립보드+PASTE는 실제 키 입력처럼
    // 인식되어 버튼 활성화를 트리거함.
    // ────────────────────────────────────────────────────────────────

    private fun trySetText(root: AccessibilityNodeInfo, pkg: String) {
        if (textSetDone) return
        val req = pending ?: return

        val field = findMessageInput(root, pkg)
        if (field == null) {
            Log.d(TAG, "Input field not found yet (pkg=$pkg)")
            return
        }

        // 1) 클립보드에 메시지 복사
        try {
            val clipboard = getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager
            clipboard.setPrimaryClip(ClipData.newPlainText("msg", req.message))
        } catch (e: Exception) {
            Log.w(TAG, "Clipboard copy failed: ${e.message} — falling back to ACTION_SET_TEXT")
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
            toast("✏️ 3단계: 텍스트 입력 (SET_TEXT 폴백)")
            handler.postDelayed({ scheduleClickSend(0) }, 500L)
            return
        }

        // 2) 입력창에 포커스
        field.performAction(AccessibilityNodeInfo.ACTION_ACCESSIBILITY_FOCUS)
        field.performAction(AccessibilityNodeInfo.ACTION_FOCUS)

        // 3) 기존 내용 전체 선택 후 붙여넣기 (덮어쓰기)
        field.performAction(AccessibilityNodeInfo.ACTION_SET_TEXT,
            Bundle().apply {
                putCharSequence(
                    AccessibilityNodeInfo.ACTION_ARGUMENT_SET_TEXT_CHARSEQUENCE, "")
            })

        // 4) 붙여넣기 — 실제 키보드 입력처럼 인식
        field.performAction(AccessibilityNodeInfo.ACTION_PASTE)

        textSetDone = true
        Log.i(TAG, "Text pasted via clipboard for job=${req.jobId} pkg=$pkg")
        toast("✏️ 3단계: 클립보드 붙여넣기 완료 — 버튼 탐색 시작")

        // 붙여넣기 후 Samsung Messages UI가 버튼 활성화하도록 800ms 대기
        handler.postDelayed({ scheduleClickSend(0) }, 800L)
    }

    // ────────────────────────────────────────────────────────────────
    // Phase 2: 전송 버튼 클릭 — GestureDescription 우선, ACTION_CLICK 폴백
    //
    // GestureDescription: 실제 손가락 터치를 시뮬레이션 → Samsung 보안 우회
    // ACTION_CLICK: GestureDescription 실패 시 폴백
    // ────────────────────────────────────────────────────────────────

    private fun scheduleClickSend(attempt: Int) {
        if (state != State.COMPOSING || pending == null) return

        if (attempt >= SEND_MAX_ATTEMPTS) {
            Log.w(TAG, "Send button not found after $SEND_MAX_ATTEMPTS attempts")
            toast("❌ 전송 버튼 탐색 실패 (${SEND_MAX_ATTEMPTS}회)")
            finalize("failed", null, "전송 버튼 탐색 실패 (pkg=$lastPkg)")
            return
        }

        val root = rootInActiveWindow
        if (root == null) {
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
        val btnEnabled   = btn?.isEnabled   == true
        val btnClickable = btn?.isClickable  == true
        val btnReady     = btn != null && btnEnabled && btnClickable

        // 버튼 좌표 (GestureDescription용) — recycle 전에 저장
        val btnBounds = if (btn != null) Rect().also { btn.getBoundsInScreen(it) } else null

        if (attempt % 3 == 0) {
            toast("🔍 4단계: 버튼 탐색 (${attempt + 1}/${SEND_MAX_ATTEMPTS}) found=${btn != null} ready=$btnReady")
        }

        if (btnReady && btnBounds != null) {
            val gestureOk = gestureClick(btnBounds)
            if (!gestureOk) {
                // GestureDescription 실패 시 ACTION_CLICK 폴백
                btn.performAction(AccessibilityNodeInfo.ACTION_CLICK)
            }

            Log.i(TAG, "Send clicked (attempt=$attempt gestureOk=$gestureOk) job=${pending?.jobId}")
            toast("🖱️ 5단계: 전송 버튼 클릭! (${attempt + 1}번째, gesture=$gestureOk)")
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

    /**
     * GestureDescription으로 좌표 터치 시뮬레이션.
     * ACTION_CLICK과 달리 실제 손가락 입력처럼 처리되어
     * Samsung 앱 내부 보안 검사를 우회할 수 있음.
     */
    private fun gestureClick(bounds: Rect): Boolean {
        if (bounds.isEmpty) return false
        return try {
            val x = bounds.centerX().toFloat()
            val y = bounds.centerY().toFloat()
            val path = Path().apply { moveTo(x, y) }
            val stroke = GestureDescription.StrokeDescription(path, 0L, 50L)
            val gesture = GestureDescription.Builder().addStroke(stroke).build()
            dispatchGesture(gesture, null, null)
        } catch (e: Exception) {
            Log.w(TAG, "GestureDescription failed: ${e.message}")
            false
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

        for (desc in listOf("전송", "보내기", "Send message", "메시지 전송", "Send")) {
            root.findAccessibilityNodeInfosByText(desc)
                ?.firstOrNull { it.isEnabled && it.isClickable }
                ?.let { return it }
        }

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
