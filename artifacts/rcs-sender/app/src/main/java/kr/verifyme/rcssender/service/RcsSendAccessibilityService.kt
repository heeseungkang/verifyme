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
 * Samsung Messages 자동화 — Intent로 작성 화면을 연 후
 * AccessibilityService로 입력창 채우기 → 전송 버튼 클릭.
 *
 * 클릭 3단계 폴백:
 *   1. GestureDescription (좌표 기반 실제 터치 시뮬레이션)
 *   2. ACTION_CLICK (노드 직접 클릭)
 *   3. 부모 노드 탐색 후 클릭 (최대 6레벨)
 *
 * flagIncludeNotImportantViews: Samsung이 버튼을 "비중요"로 마킹해도 탐색 가능
 * canPerformGestures: dispatchGesture() 허용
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
    // Intent 실행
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
    // Phase 1: 텍스트 입력 — 클립보드 붙여넣기 우선
    // ────────────────────────────────────────────────────────────────

    private fun trySetText(root: AccessibilityNodeInfo, pkg: String) {
        if (textSetDone) return
        val req = pending ?: return

        val field = findMessageInput(root, pkg)
        if (field == null) {
            Log.d(TAG, "Input field not found yet (pkg=$pkg)")
            return
        }

        // 클립보드 복사 후 붙여넣기 (실제 키보드 입력처럼 인식 → 발송 버튼 활성화)
        try {
            val clipboard = getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager
            clipboard.setPrimaryClip(ClipData.newPlainText("msg", req.message))

            field.performAction(AccessibilityNodeInfo.ACTION_ACCESSIBILITY_FOCUS)
            field.performAction(AccessibilityNodeInfo.ACTION_FOCUS)

            // 기존 내용 지우기
            field.performAction(
                AccessibilityNodeInfo.ACTION_SET_TEXT,
                Bundle().apply {
                    putCharSequence(AccessibilityNodeInfo.ACTION_ARGUMENT_SET_TEXT_CHARSEQUENCE, "")
                }
            )

            // 붙여넣기
            field.performAction(AccessibilityNodeInfo.ACTION_PASTE)
            textSetDone = true
            Log.i(TAG, "Text pasted via clipboard for job=${req.jobId} pkg=$pkg")
            toast("✏️ 3단계: 텍스트 입력 완료")
        } catch (e: Exception) {
            // 폴백: ACTION_SET_TEXT
            field.performAction(
                AccessibilityNodeInfo.ACTION_SET_TEXT,
                Bundle().apply {
                    putCharSequence(AccessibilityNodeInfo.ACTION_ARGUMENT_SET_TEXT_CHARSEQUENCE, req.message)
                }
            )
            textSetDone = true
            Log.w(TAG, "Clipboard failed, used SET_TEXT: ${e.message}")
            toast("✏️ 3단계: 텍스트 입력 완료 (SET_TEXT 폴백)")
        }

        // 붙여넣기 후 Samsung Messages UI 업데이트 대기
        handler.postDelayed({ scheduleClickSend(0) }, 800L)
    }

    // ────────────────────────────────────────────────────────────────
    // Phase 2: 전송 버튼 클릭 (재시도 루프)
    //
    // 3단계 폴백:
    //   1. GestureDescription (좌표 터치)
    //   2. ACTION_CLICK (노드 직접)
    //   3. 부모 노드 탐색 후 클릭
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

        // recycle 전에 모든 속성 및 좌표 저장
        val btnEnabled   = btn?.isEnabled   == true
        val btnClickable = btn?.isClickable  == true
        val btnVisible   = btn?.isVisibleToUser == true
        val hasClickAction = btn?.actionList?.any {
            it.id == AccessibilityNodeInfo.ACTION_CLICK
        } == true
        val btnBounds = if (btn != null) Rect().also { btn.getBoundsInScreen(it) } else null

        // 버튼 준비 조건: enabled + (clickable 또는 actionList에 ACTION_CLICK 존재)
        val btnReady = btn != null && btnEnabled && (btnClickable || hasClickAction)

        if (attempt % 3 == 0) {
            toast("🔍 4단계: 버튼 탐색 (${attempt + 1}/${SEND_MAX_ATTEMPTS}) found=${btn != null} enabled=$btnEnabled clickable=$btnClickable action=$hasClickAction visible=$btnVisible")
        }

        if (btnReady && btnBounds != null) {
            // 1순위: GestureDescription (실제 터치)
            val gestureOk = gestureClick(btnBounds)

            // 2순위: ACTION_CLICK
            if (!gestureOk) {
                btn!!.performAction(AccessibilityNodeInfo.ACTION_CLICK)
            }

            Log.i(TAG, "Send clicked attempt=$attempt gestureOk=$gestureOk job=${pending?.jobId}")
            toast("🖱️ 5단계: 전송 버튼 클릭! (${attempt + 1}번째, gesture=$gestureOk)")
            state = State.SENT
            root.recycle()

            val freshRoot = rootInActiveWindow
            val sendType = if (freshRoot != null) {
                detectSendType(freshRoot, pkg).also { freshRoot.recycle() }
            } else "sms"

            handler.postDelayed({ finalize("submitted", sendType, null) }, 1_500L)

        } else if (btn != null && btnEnabled && !btnClickable && btnBounds != null) {
            // 3순위: 부모 노드 탐색 클릭 (버튼이 있지만 clickable=false인 경우)
            Log.d(TAG, "Trying parent node click (attempt=$attempt)")
            toast("🔍 부모 노드 탐색 클릭 시도")
            val parentClicked = clickClickableParent(btn)
            if (!parentClicked) {
                // 부모도 안 되면 좌표 클릭
                gestureClick(btnBounds)
            }
            state = State.SENT
            root.recycle()

            val freshRoot = rootInActiveWindow
            val sendType = if (freshRoot != null) {
                detectSendType(freshRoot, pkg).also { freshRoot.recycle() }
            } else "sms"
            handler.postDelayed({ finalize("submitted", sendType, null) }, 1_500L)

        } else {
            Log.d(TAG, "Send btn not ready attempt=$attempt found=${btn != null} enabled=$btnEnabled clickable=$btnClickable pkg=$pkg")
            root.recycle()
            handler.postDelayed({ scheduleClickSend(attempt + 1) }, SEND_RETRY_INTERVAL)
        }
    }

    // ────────────────────────────────────────────────────────────────
    // GestureDescription — 좌표 기반 실제 터치 시뮬레이션
    // canPerformGestures="true" 필요 (accessibility_service_config.xml)
    // ────────────────────────────────────────────────────────────────

    private fun gestureClick(bounds: Rect): Boolean {
        if (bounds.isEmpty) return false
        return try {
            val x = bounds.centerX().toFloat()
            val y = bounds.centerY().toFloat()
            val path = Path().apply { moveTo(x, y) }
            val stroke = GestureDescription.StrokeDescription(path, 0L, 100L)
            val gesture = GestureDescription.Builder().addStroke(stroke).build()
            dispatchGesture(gesture, null, null)
        } catch (e: Exception) {
            Log.w(TAG, "GestureDescription failed: ${e.message}")
            false
        }
    }

    // ────────────────────────────────────────────────────────────────
    // 부모 노드 탐색 클릭 — 최대 6레벨까지 올라가며 클릭 가능한 노드 탐색
    // 원인 4: 아이콘 노드(clickable=false)의 부모 레이아웃이 실제 클릭 대상인 경우
    // ────────────────────────────────────────────────────────────────

    private fun clickClickableParent(node: AccessibilityNodeInfo): Boolean {
        var current: AccessibilityNodeInfo? = node
        var depth = 0
        while (current != null && depth < 6) {
            if (current.isEnabled && current.isClickable &&
                current.actionList.any { it.id == AccessibilityNodeInfo.ACTION_CLICK }) {
                val result = current.performAction(AccessibilityNodeInfo.ACTION_CLICK)
                Log.i(TAG, "Parent click at depth=$depth result=$result")
                return result
            }
            current = current.parent
            depth++
        }
        return false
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
    // 전송 버튼 탐색 — ID → content-desc → 재귀 순서
    // flagIncludeNotImportantViews 덕분에 Samsung이 "비중요"로 마킹한 버튼도 탐색 가능
    // ────────────────────────────────────────────────────────────────

    private fun findSendButton(root: AccessibilityNodeInfo, pkg: String): AccessibilityNodeInfo? {
        val idCandidates = buildList {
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

        // 전략 1: 알려진 ID — enabled + (clickable 또는 ACTION_CLICK 액션 보유)
        for (id in idCandidates) {
            val node = root.findAccessibilityNodeInfosByViewId(id)
                ?.firstOrNull { node ->
                    val desc = node.contentDescription?.toString() ?: ""
                    val isVoice = desc.contains("음성") || desc.contains("voice", ignoreCase = true)
                    val hasAction = node.actionList.any { it.id == AccessibilityNodeInfo.ACTION_CLICK }
                    node.isEnabled && !isVoice && (node.isClickable || hasAction)
                }
            if (node != null) return node
        }

        // 전략 2: content-desc 완전 일치
        for (desc in listOf("전송", "보내기", "Send message", "메시지 전송", "Send")) {
            val node = root.findAccessibilityNodeInfosByText(desc)
                ?.firstOrNull { it.isEnabled && (it.isClickable || it.actionList.any { a -> a.id == AccessibilityNodeInfo.ACTION_CLICK }) }
            if (node != null) return node
        }

        // 전략 3: content-desc 부분 일치 재귀 (음성 메시지 제외)
        val byDesc = findByContentDescContains(
            root,
            keywords = listOf("전송", "보내기", "Send"),
            exclude  = listOf("안 됨", "failed", "음성", "voice"),
        )
        if (byDesc != null) return byDesc

        // 전략 4: ID에 "send" 포함된 활성화된 버튼 (가장 넓은 매칭)
        val allNodes = mutableListOf<AccessibilityNodeInfo>()
        collectAllNodes(root, allNodes)
        return allNodes.find { node ->
            val id = node.viewIdResourceName ?: ""
            val cls = node.className?.toString() ?: ""
            id.contains("send", ignoreCase = true) &&
            node.isEnabled &&
            (node.isClickable || node.actionList.any { it.id == AccessibilityNodeInfo.ACTION_CLICK }) &&
            !id.contains("icon", ignoreCase = true)
        }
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

    private fun collectAllNodes(node: AccessibilityNodeInfo, list: MutableList<AccessibilityNodeInfo>) {
        list.add(node)
        for (i in 0 until node.childCount) {
            node.getChild(i)?.let { collectAllNodes(it, list) }
        }
    }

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
        if (root.isEnabled &&
            (root.isClickable || root.actionList.any { it.id == AccessibilityNodeInfo.ACTION_CLICK }) &&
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
