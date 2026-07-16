package kr.verifyme.rcssender.service

import android.accessibilityservice.AccessibilityService
import android.accessibilityservice.GestureDescription
import android.content.ClipData
import android.view.accessibility.AccessibilityWindowInfo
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
import android.view.inputmethod.InputMethodManager
import android.widget.Toast
import kr.verifyme.rcssender.WakeScreenActivity

/**
 * Samsung Messages 자동화.
 *
 * 전략 순서:
 *   Phase-1: sms_body로 이미 채워진 경우 → 텍스트 조작 없이 바로 전송 버튼 클릭
 *   Phase-2: 클립보드 붙여넣기 → 전송 버튼 클릭 (3단계 폴백)
 *   Phase-3: 소프트 키보드의 "보내기" 키 직접 클릭
 *   Phase-4: 키보드 닫기(BACK) → 전송 버튼 재탐색 후 클릭
 *
 * 클릭 3단계 폴백:
 *   1. GestureDescription (좌표 기반 터치 시뮬레이션)
 *   2. ACTION_CLICK (노드 직접)
 *   3. 부모 노드 탐색 (최대 6레벨)
 *
 * 설정 필수: canPerformGestures="true", flagIncludeNotImportantViews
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

        private const val SEND_TIMEOUT_MS      = 30_000L
        private const val COMPOSE_WAIT_MS      =  1_800L
        private const val SEND_RETRY_INTERVAL  =    500L
        private const val SEND_MAX_ATTEMPTS    =    20
        private const val ATTEMPT_KEYBOARD_SEND =    8   // Phase-3: 키보드 "보내기" 키 시도
        private const val ATTEMPT_KEYBOARD_DISMISS = 12  // Phase-4: 키보드 닫기 시도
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
    private var keyboardDismissed = false
    private var phase1Tried = false     // sms_body 직접 클릭 시도 여부
    private var pasteAttempted = false  // 클립보드 붙여넣기 시도 여부

    enum class State { IDLE, WAITING_COMPOSE, COMPOSING, SENT }

    // ─────────────────────────────────────────────────────────────────
    // Toast 디버그
    // ─────────────────────────────────────────────────────────────────

    private fun toast(msg: String) {
        Log.i(TAG, "[TOAST] $msg")
        handler.post {
            Toast.makeText(applicationContext, msg, Toast.LENGTH_SHORT).show()
        }
    }

    // ─────────────────────────────────────────────────────────────────
    // 공개 API
    // ─────────────────────────────────────────────────────────────────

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

    /**
     * 자동화 상태와 무관하게 현재 화면의 전송 버튼을 즉시 클릭.
     * 키보드의 수동/재시도 발송에서 호출.
     * COMPOSING 상태이면 기존 자동화 흐름도 이어서 처리.
     */
    fun forceClickSendButton() {
        val root = rootInActiveWindow ?: run {
            Log.w(TAG, "forceClickSendButton: 활성 창 없음")
            toast("❌ 활성 창 없음 — Samsung Messages가 열려 있어야 합니다")
            return
        }
        val pkg = root.packageName?.toString() ?: "unknown"

        if (pkg !in ALL_PKGS) {
            root.recycle()
            Log.w(TAG, "forceClickSendButton: 현재 앱($pkg)은 메시지 앱이 아님")
            toast("⚠️ Samsung Messages로 전환 후 다시 시도")
            return
        }

        val btn = findSendButton(root, pkg)
        if (btn == null) {
            root.recycle()
            Log.w(TAG, "forceClickSendButton: 전송 버튼 없음 (pkg=$pkg)")
            toast("❌ 전송 버튼 없음 — 내용 입력 후 다시 시도")
            return
        }
        if (!isButtonReady(btn)) {
            root.recycle()
            Log.w(TAG, "forceClickSendButton: 버튼 비활성 상태")
            toast("⚠️ 전송 버튼 비활성 — 내용 입력 확인")
            return
        }

        val ok = performClick(btn, root)
        Log.i(TAG, "forceClickSendButton: click=$ok pkg=$pkg")
        toast(if (ok) "🖱️ 전송 버튼 클릭!" else "⚠️ 클릭 실패 — 접근성 권한 확인")

        if (state == State.COMPOSING && pending != null) {
            state = State.SENT
            val fr = rootInActiveWindow
            val st = if (fr != null) detectSendType(fr, pkg).also { fr.recycle() } else "sms"
            handler.postDelayed({ finalize("submitted", st, null) }, 1_500L)
        }

        root.recycle()
    }

    /**
     * 커스텀 키보드(RcsSenderKeyboard)가 텍스트를 이미 InputConnection으로 주입한 뒤
     * 호출하는 폴백 — 접근성 서비스가 Samsung Messages 전송 버튼을 직접 클릭한다.
     */
    fun triggerSendButtonClick() {
        if (state != State.COMPOSING) {
            Log.w(TAG, "triggerSendButtonClick ignored — state=$state")
            return
        }
        toast("🖱️ 키보드 요청: 전송 버튼 클릭")
        scheduleClickSend(0)
    }

    fun sendMessage(req: SendRequest): Boolean {
        if (state != State.IDLE) {
            toast("⚠️ 이전 발송 진행 중 — 무시됨")
            return false
        }
        pending = req
        state = State.WAITING_COMPOSE
        textSetDone = false
        keyboardDismissed = false
        phase1Tried = false
        pasteAttempted = false
        toast("📨 1단계: 메시지 앱 열기")
        openMessagingApp(req.phone, req.message)

        timeoutRunnable = Runnable {
            if (state != State.IDLE && state != State.SENT) {
                toast("❌ 타임아웃")
                finalize("failed", null, "Timeout (pkg=$lastPkg)")
            }
        }.also { handler.postDelayed(it, SEND_TIMEOUT_MS) }
        return true
    }

    // ─────────────────────────────────────────────────────────────────
    // Intent 실행
    // ─────────────────────────────────────────────────────────────────

    /**
     * +82로 시작하는 국제번호를 한국 국내번호(0으로 시작)로 변환.
     * +821012345678 → 01012345678
     */
    private fun normalizePhone(phone: String): String {
        val digits = phone.replace(Regex("[^0-9+]"), "")
        return if (digits.startsWith("+82")) "0" + digits.removePrefix("+82")
        else digits
    }

    private fun openMessagingApp(phone: String, body: String) {
        val cleanPhone = normalizePhone(phone)
        val uri = Uri.parse("smsto:$cleanPhone")
        for (pkg in listOf(PKG_SAMSUNG, PKG_CHAT_PLUS)) {
            try {
                startActivity(Intent(Intent.ACTION_SENDTO).apply {
                    data = uri
                    putExtra("sms_body", body)
                    setPackage(pkg)
                    addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP)
                })
                Log.i(TAG, "Opened $pkg")
                toast("📱 앱 실행")
                return
            } catch (_: Exception) {}
        }
        try {
            startActivity(Intent(Intent.ACTION_SENDTO).apply {
                data = uri
                putExtra("sms_body", body)
                addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP)
            })
            toast("📱 기본 메시지 앱 실행")
        } catch (e: Exception) {
            toast("❌ 메시지 앱 없음")
            finalize("failed", null, "메시지 앱 실행 불가: ${e.message}")
        }
    }

    // ─────────────────────────────────────────────────────────────────
    // AccessibilityEvent 처리
    // ─────────────────────────────────────────────────────────────────

    override fun onAccessibilityEvent(event: AccessibilityEvent) {
        if (state == State.IDLE || pending == null) return
        val pkg = event.packageName?.toString() ?: return
        if (pkg !in ALL_PKGS) return
        lastPkg = pkg

        when (state) {
            State.WAITING_COMPOSE -> {
                if (event.eventType == AccessibilityEvent.TYPE_WINDOW_STATE_CHANGED) {
                    state = State.COMPOSING
                    toast("🪟 2단계: 작성 화면 감지")
                    // 우리 키보드가 아니면 자동 전환 시도 (비동기, 흐름 차단 안 함)
                    handler.postDelayed({ tryAutoSwitchKeyboard() }, 400L)
                    // Phase-1: sms_body로 이미 채워진 경우 바로 클릭 시도
                    handler.postDelayed({
                        if (!phase1Tried) {
                            phase1Tried = true
                            val root = rootInActiveWindow
                            if (root != null) {
                                // 수신번호 검증 — 불일치 시 발송 취소
                                val expectedPhone = pending?.phone
                                if (expectedPhone != null && !verifyRecipient(root, expectedPhone)) {
                                    root.recycle()
                                    finalize("failed", null, "수신번호 불일치")
                                    return@postDelayed
                                }
                                val btn = findSendButton(root, pkg)
                                val ready = isButtonReady(btn)
                                if (ready && btn != null) {
                                    toast("⚡ Phase-1: sms_body 버튼 이미 활성 → 바로 클릭")
                                    performClick(btn, root)   // root 재활용 전에 클릭
                                    root.recycle()
                                    state = State.SENT
                                    handler.postDelayed({
                                        val fr = rootInActiveWindow
                                        val st = if (fr != null) detectSendType(fr, pkg).also { fr.recycle() } else "sms"
                                        finalize("submitted", st, null)
                                    }, 1_500L)
                                    return@postDelayed
                                }
                                root.recycle()
                            }
                            // Phase-1 실패 → 텍스트 입력 후 클릭
                            toast("✏️ Phase-2: 텍스트 입력 시작")
                            handler.postDelayed({
                                val r = rootInActiveWindow ?: return@postDelayed
                                trySetText(r, pkg)
                                r.recycle()
                            }, 300L)
                        }
                    }, COMPOSE_WAIT_MS)
                }
            }
            State.COMPOSING -> {
                if (!textSetDone && !pasteAttempted &&
                    (event.eventType == AccessibilityEvent.TYPE_WINDOW_CONTENT_CHANGED ||
                     event.eventType == AccessibilityEvent.TYPE_WINDOW_STATE_CHANGED)) {
                    val root = rootInActiveWindow ?: return
                    trySetText(root, pkg)
                    root.recycle()
                }
            }
            else -> {}
        }
    }

    // ─────────────────────────────────────────────────────────────────
    // Phase-2: 텍스트 입력 (클립보드 붙여넣기)
    // ─────────────────────────────────────────────────────────────────

    private fun trySetText(root: AccessibilityNodeInfo, pkg: String) {
        if (textSetDone || pasteAttempted) return
        val req = pending ?: return

        val field = findMessageInput(root, pkg)
        if (field == null) {
            Log.d(TAG, "Input field not found (pkg=$pkg)")
            return
        }

        // 필드에 이미 텍스트가 있으면 paste 생략
        val existingText = field.text?.toString() ?: ""
        if (existingText.isNotBlank()) {
            textSetDone = true
            pasteAttempted = true
            Log.i(TAG, "Text already present (len=${existingText.length}), skipping paste")
            toast("✏️ 텍스트 이미 있음 → paste 생략, 커서 이동으로 버튼 활성화")
            // 커서를 끝으로 이동 → Samsung Messages TextWatcher 재실행 → 전송 버튼 활성화
            forceCursorToEnd(field, existingText.length)
            handler.postDelayed({ scheduleClickSend(0) }, 600L)
            return
        }

        // ① ACTION_SET_TEXT 우선 시도 (Samsung Messages TextWatcher 가장 잘 깨움)
        pasteAttempted = true
        field.performAction(AccessibilityNodeInfo.ACTION_ACCESSIBILITY_FOCUS)
        field.performAction(AccessibilityNodeInfo.ACTION_FOCUS)

        val setTextArgs = Bundle().apply {
            putCharSequence(AccessibilityNodeInfo.ACTION_ARGUMENT_SET_TEXT_CHARSEQUENCE, req.message)
        }
        val setOk = field.performAction(AccessibilityNodeInfo.ACTION_SET_TEXT, setTextArgs)

        if (setOk) {
            textSetDone = true
            Log.i(TAG, "ACTION_SET_TEXT succeeded job=${req.jobId}")
            toast("✏️ 3단계: SET_TEXT 완료")
            forceCursorToEnd(field, req.message.length)
        } else {
            // ② 폴백: 클립보드 붙여넣기
            try {
                val cb = getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager
                cb.setPrimaryClip(ClipData.newPlainText("msg", req.message))
                field.performAction(AccessibilityNodeInfo.ACTION_PASTE)
                textSetDone = true
                Log.i(TAG, "Clipboard paste done job=${req.jobId}")
                toast("✏️ 3단계: 클립보드 붙여넣기 완료")
                forceCursorToEnd(field, req.message.length)
            } catch (e: Exception) {
                textSetDone = true
                Log.w(TAG, "Both SET_TEXT and paste failed: ${e.message}")
                toast("⚠️ 텍스트 입력 실패 — 재시도 중")
            }
        }
        handler.postDelayed({ scheduleClickSend(0) }, 900L)
    }

    /**
     * 커서를 끝으로 이동시켜 Samsung Messages TextWatcher를 재실행한다.
     * sms_body로 사전 입력된 텍스트가 있을 때 전송 버튼이 비활성인 경우 해소.
     */
    private fun forceCursorToEnd(field: AccessibilityNodeInfo, length: Int) {
        val len = if (length >= 0) length else (field.text?.length ?: 0)
        val sel = Bundle().apply {
            putInt(AccessibilityNodeInfo.ACTION_ARGUMENT_SELECTION_START_INT, len)
            putInt(AccessibilityNodeInfo.ACTION_ARGUMENT_SELECTION_END_INT, len)
        }
        field.performAction(AccessibilityNodeInfo.ACTION_SET_SELECTION, sel)
    }

    // ─────────────────────────────────────────────────────────────────
    // Phase-2/3/4: 전송 버튼 클릭 재시도 루프
    // ─────────────────────────────────────────────────────────────────

    private fun scheduleClickSend(attempt: Int) {
        if (state != State.COMPOSING || pending == null) return

        if (attempt >= SEND_MAX_ATTEMPTS) {
            toast("❌ 전송 버튼 탐색 실패 (${SEND_MAX_ATTEMPTS}회)")
            finalize("failed", null, "전송 버튼 탐색 실패 (pkg=$lastPkg)")
            return
        }

        // Phase-3: 소프트 키보드 "보내기" 키 시도
        // ★ RCS 키보드가 활성일 때만 실행
        //   Samsung 키보드 Enter 클릭 → RCS 모드에서 줄바꿈(임시저장) 버그 방지
        if (attempt == ATTEMPT_KEYBOARD_SEND) {
            if (!isOurKeyboardActive()) {
                Log.d(TAG, "Phase-3: 삼성 키보드 감지 → 키보드 재전환 시도")
                toast("⌨️ Phase-3: 삼성 키보드 감지 — RCS 키보드로 재전환 시도")
                // 키보드 전환 재시도 후 1.5s 뒤 다시 확인
                tryAutoSwitchKeyboard()
                handler.postDelayed({ scheduleClickSend(attempt + 1) }, 1_500L)
                return
            }
            toast("⌨️ Phase-3: RCS 키보드 '보내기' 키 시도")
            if (trySendViaKeyboard()) {
                state = State.SENT
                val fr = rootInActiveWindow
                val st = if (fr != null) detectSendType(fr, lastPkg ?: "").also { fr.recycle() } else "sms"
                handler.postDelayed({ finalize("submitted", st, null) }, 1_500L)
                return
            }
            Log.d(TAG, "Keyboard send key not found, continuing retry")
        }

        // Phase-4: 키보드 닫기 (키보드가 실제로 열려 있을 때만)
        if (attempt == ATTEMPT_KEYBOARD_DISMISS && !keyboardDismissed) {
            val hasKb = windows?.any { it.type == AccessibilityWindowInfo.TYPE_INPUT_METHOD } == true
            if (hasKb) {
                keyboardDismissed = true
                toast("⬇️ Phase-4: 키보드 닫기 (BACK)")
                performGlobalAction(GLOBAL_ACTION_BACK)
                handler.postDelayed({ scheduleClickSend(attempt + 1) }, 800L)
            } else {
                // 키보드 없음 → BACK 생략, 바로 다음 시도
                Log.d(TAG, "Phase-4: 키보드 없음 — dismiss 스킵")
                keyboardDismissed = true
                handler.postDelayed({ scheduleClickSend(attempt + 1) }, 200L)
            }
            return
        }

        val root = rootInActiveWindow
        if (root == null) {
            handler.postDelayed({ scheduleClickSend(attempt + 1) }, SEND_RETRY_INTERVAL)
            return
        }

        val pkg = lastPkg ?: root.packageName?.toString() ?: run {
            root.recycle()
            handler.postDelayed({ scheduleClickSend(attempt + 1) }, SEND_RETRY_INTERVAL)
            return
        }

        val btn = findSendButton(root, pkg)
        val ready = isButtonReady(btn)
        val bounds = if (btn != null) Rect().also { btn.getBoundsInScreen(it) } else null
        val hasClickAction = btn?.actionList?.any { it.id == AccessibilityNodeInfo.ACTION_CLICK } == true

        if (attempt % 4 == 0) {
            toast("🔍 버튼 탐색 (${attempt + 1}/${SEND_MAX_ATTEMPTS}) found=${btn != null} ready=$ready action=$hasClickAction")
        }

        // 버튼이 있지만 비활성 상태 → 메시지 필드 재포커스로 Samsung TextWatcher 재실행
        if (btn != null && !btn.isEnabled && attempt % 3 == 0) {
            val field = findMessageInput(root, pkg)
            if (field != null) {
                field.performAction(AccessibilityNodeInfo.ACTION_FOCUS)
                field.performAction(AccessibilityNodeInfo.ACTION_ACCESSIBILITY_FOCUS)
                val textLen = field.text?.length ?: 0
                if (textLen > 0) forceCursorToEnd(field, textLen)
                Log.d(TAG, "Button disabled → re-focused message field len=$textLen attempt=$attempt")
            }
        }

        when {
            ready && bounds != null -> {
                val ok = performClick(btn!!, root)
                Log.i(TAG, "Send clicked attempt=$attempt result=$ok")
                toast("🖱️ 5단계: 전송 클릭! (${attempt + 1}번째) ok=$ok")
                state = State.SENT
                root.recycle()
                val fr = rootInActiveWindow
                val st = if (fr != null) detectSendType(fr, pkg).also { fr.recycle() } else "sms"
                handler.postDelayed({ finalize("submitted", st, null) }, 1_500L)
            }

            // 버튼은 있지만 clickable=false → 부모 노드 탐색
            btn != null && btn.isEnabled && !btn.isClickable && bounds != null -> {
                toast("🔼 부모 노드 탐색 클릭")
                val parentOk = clickClickableParent(btn)
                if (!parentOk) gestureClickLong(bounds)
                state = State.SENT
                root.recycle()
                val fr = rootInActiveWindow
                val st = if (fr != null) detectSendType(fr, pkg).also { fr.recycle() } else "sms"
                handler.postDelayed({ finalize("submitted", st, null) }, 1_500L)
            }

            else -> {
                // Phase-5: 마지막 수단 — 200ms 롱 제스처 + IME_ACTION 시도
                if (attempt == SEND_MAX_ATTEMPTS - 4) {
                    Log.i(TAG, "Phase-5: 롱 제스처 + IME_ACTION 시도 attempt=$attempt")
                    toast("🆘 Phase-5: 강제 전송 시도")
                    val field = findMessageInput(root, pkg)
                    if (field != null) {
                        forceCursorToEnd(field, field.text?.length ?: 0)
                        val sendBtn2 = findSendButton(root, pkg)
                        if (sendBtn2 != null) {
                            val b2 = Rect().also { sendBtn2.getBoundsInScreen(it) }
                            if (!b2.isEmpty) gestureClickLong(b2)
                        }
                    }
                }
                Log.d(TAG, "Btn not ready attempt=$attempt found=${btn != null} enabled=${btn?.isEnabled} clickable=${btn?.isClickable}")
                root.recycle()
                handler.postDelayed({ scheduleClickSend(attempt + 1) }, SEND_RETRY_INTERVAL)
            }
        }
    }

    // ─────────────────────────────────────────────────────────────────
    // IME 확인 / 자동 전환
    // ─────────────────────────────────────────────────────────────────

    /** true = 현재 활성 소프트 키보드가 우리 앱 패키지 */
    private fun isOurKeyboardActive(): Boolean {
        val wins = windows ?: return false
        val kbWin = wins.find { it.type == AccessibilityWindowInfo.TYPE_INPUT_METHOD } ?: return false
        val kbRoot = kbWin.root ?: return false
        val kbPkg  = kbRoot.packageName?.toString() ?: ""
        kbRoot.recycle()
        return kbPkg == packageName
    }

    /**
     * 현재 활성 IME가 우리 키보드가 아니면 자동 전환을 시도한다.
     * ① 접근성 창에서 IME 전환 버튼 탐색 → 클릭
     * ② 실패 시 InputMethodManager.showInputMethodPicker() 폴백
     * ③ 2초 후에도 미전환이면 ①을 한 번 더 재시도
     * 성공 여부와 무관하게 호출 즉시 반환(비동기). 자동화 흐름은 계속 진행.
     */
    private fun tryAutoSwitchKeyboard() {
        if (isOurKeyboardActive()) {
            Log.d(TAG, "tryAutoSwitchKeyboard: already active")
            return
        }
        Log.i(TAG, "tryAutoSwitchKeyboard: 시작")
        toast("⌨️ RCS 키보드로 자동 전환 시도 중...")

        if (tryClickImeSwitcherButton()) return

        // 폴백: InputMethodManager.showInputMethodPicker()
        Log.w(TAG, "tryAutoSwitchKeyboard: IME 전환 버튼 없음 → showInputMethodPicker 폴백")
        try {
            val imm = getSystemService(Context.INPUT_METHOD_SERVICE) as InputMethodManager
            @Suppress("DEPRECATION")
            imm.showInputMethodPicker()
            toast("⌨️ 키보드 선택 창 — 'RCS 발송기' 키보드를 선택하세요")
            handler.postDelayed({ clickOurKeyboardInPicker() }, 1_200L)
        } catch (e: Exception) {
            Log.w(TAG, "showInputMethodPicker 실패: ${e.message}")
            toast("⚠️ 키보드 자동 전환 실패 — RCS 발송기 키보드를 직접 선택하세요")
        }

        // 2초 후에도 우리 키보드가 아니면 재시도
        handler.postDelayed({
            if (!isOurKeyboardActive()) {
                Log.i(TAG, "tryAutoSwitchKeyboard: 2s 후 재시도")
                tryClickImeSwitcherButton()
            }
        }, 2_000L)
    }

    /**
     * 모든 접근성 창에서 IME 전환 버튼을 찾아 클릭한다.
     * 성공 시 true (피커 클릭 스케줄 포함).
     */
    private fun tryClickImeSwitcherButton(): Boolean {
        val allWins = windows ?: return false
        val switcherKeywords = listOf(
            "키보드 전환", "입력 방법 변경", "입력 방법 전환",
            "Change keyboard", "Switch input", "Switch keyboard",
            "Change input", "change input method",
        )
        for (win in allWins) {
            val root = win.root ?: continue
            val btn = findByContentDescContains(root, switcherKeywords)
            if (btn != null) {
                val ok = btn.performAction(AccessibilityNodeInfo.ACTION_CLICK)
                root.recycle()
                Log.i(TAG, "IME switcher clicked (win type=${win.type}) ok=$ok")
                if (ok) {
                    handler.postDelayed({ clickOurKeyboardInPicker() }, 900L)
                    return true
                }
            } else {
                root.recycle()
            }
        }
        return false
    }

    /**
     * IME 피커(시스템 다이얼로그)에서 우리 앱 키보드를 찾아 클릭한다.
     * rootInActiveWindow 대신 모든 windows를 검색 — 시스템 다이얼로그는
     * activeWindow에 포함되지 않음.
     */
    private fun clickOurKeyboardInPicker() {
        val allWins = windows ?: return
        val labels = listOf("RCS 발송기", "RCS 키보드", "rcssender", packageName)
        for (win in allWins) {
            val root = win.root ?: continue
            for (label in labels) {
                val nodes = root.findAccessibilityNodeInfosByText(label)
                val node  = nodes?.firstOrNull { it.isEnabled }
                if (node != null) {
                    node.performAction(AccessibilityNodeInfo.ACTION_CLICK)
                    root.recycle()
                    Log.i(TAG, "Clicked our keyboard in IME picker: $label (winType=${win.type})")
                    toast("✅ RCS 키보드로 전환됨")
                    return
                }
            }
            root.recycle()
        }
        Log.w(TAG, "clickOurKeyboardInPicker: our keyboard not found in any window")
        // 피커가 이미 닫혔거나 선택 완료 상태 — BACK으로 닫기 시도
        performGlobalAction(GLOBAL_ACTION_BACK)
    }

    // ─────────────────────────────────────────────────────────────────
    // Phase-3: 소프트 키보드의 "보내기" 키 클릭
    // Samsung 키보드는 SMS 작성 시 Enter 키가 "보내기"로 변경됨
    // ─────────────────────────────────────────────────────────────────

    private fun trySendViaKeyboard(): Boolean {
        val wins = windows ?: return false
        val kbWin = wins.find { it.type == AccessibilityWindowInfo.TYPE_INPUT_METHOD }
            ?: return false
        val kbRoot = kbWin.root ?: return false

        Log.d(TAG, "Keyboard window found, searching for send key")

        val keywords = listOf("보내기", "전송", "Send", "send")

        // 텍스트 검색
        for (kw in keywords) {
            val nodes = kbRoot.findAccessibilityNodeInfosByText(kw)
            val node = nodes?.firstOrNull { it.isEnabled }
            if (node != null) {
                val bounds = Rect()
                node.getBoundsInScreen(bounds)
                Log.i(TAG, "Keyboard send key found by text='$kw' bounds=$bounds")
                return gestureClick(bounds)
            }
        }

        // content-desc 재귀 검색
        val node = findByContentDescContains(kbRoot, keywords)
        if (node != null) {
            val bounds = Rect()
            node.getBoundsInScreen(bounds)
            Log.i(TAG, "Keyboard send key found by desc bounds=$bounds")
            return gestureClick(bounds)
        }

        Log.d(TAG, "Keyboard send key not found in keyboard window")
        return false
    }

    // ─────────────────────────────────────────────────────────────────
    // 클릭 실행 — GestureDescription → ACTION_CLICK → 부모 탐색
    // ─────────────────────────────────────────────────────────────────

    private fun performClick(btn: AccessibilityNodeInfo, root: AccessibilityNodeInfo): Boolean {
        val bounds = Rect()
        btn.getBoundsInScreen(bounds)

        // 1순위: 좌표 기반 터치 (canPerformGestures="true" 필요)
        if (!bounds.isEmpty && gestureClick(bounds)) return true

        // 2순위: ACTION_CLICK
        if (btn.performAction(AccessibilityNodeInfo.ACTION_CLICK)) return true

        // 3순위: 부모 노드 탐색
        return clickClickableParent(btn)
    }

    private fun gestureClick(bounds: Rect): Boolean {
        if (bounds.isEmpty) return false
        return try {
            val x = bounds.centerX().toFloat()
            val y = bounds.centerY().toFloat()
            val path = Path().apply { moveTo(x, y) }
            val stroke = GestureDescription.StrokeDescription(path, 0L, 120L)
            val gesture = GestureDescription.Builder().addStroke(stroke).build()
            dispatchGesture(gesture, null, null)
        } catch (e: Exception) {
            Log.w(TAG, "GestureDescription failed: ${e.message}")
            false
        }
    }

    /** 200ms 롱 제스처 — 일반 gestureClick이 실패할 때 Phase-5에서 사용 */
    private fun gestureClickLong(bounds: Rect): Boolean {
        if (bounds.isEmpty) return false
        return try {
            val cx = bounds.centerX().toFloat()
            val cy = bounds.centerY().toFloat()
            // 중앙 + 미세 오프셋 두 번 시도
            for ((dx, dy) in listOf(Pair(0f, 0f), Pair(-3f, -3f))) {
                val path = Path().apply { moveTo(cx + dx, cy + dy) }
                val stroke = GestureDescription.StrokeDescription(path, 0L, 200L)
                val gesture = GestureDescription.Builder().addStroke(stroke).build()
                if (dispatchGesture(gesture, null, null)) return true
            }
            false
        } catch (e: Exception) {
            Log.w(TAG, "gestureClickLong failed: ${e.message}")
            false
        }
    }

    private fun clickClickableParent(node: AccessibilityNodeInfo): Boolean {
        var cur: AccessibilityNodeInfo? = node
        var depth = 0
        while (cur != null && depth < 6) {
            if (cur.isEnabled && cur.isClickable &&
                cur.actionList.any { it.id == AccessibilityNodeInfo.ACTION_CLICK }) {
                val result = cur.performAction(AccessibilityNodeInfo.ACTION_CLICK)
                Log.i(TAG, "Parent click depth=$depth result=$result")
                return result
            }
            cur = cur.parent
            depth++
        }
        return false
    }

    // ─────────────────────────────────────────────────────────────────
    // 버튼 준비 상태 확인
    // ─────────────────────────────────────────────────────────────────

    private fun isButtonReady(btn: AccessibilityNodeInfo?): Boolean {
        if (btn == null) return false
        val hasAction = btn.actionList.any { it.id == AccessibilityNodeInfo.ACTION_CLICK }
        return btn.isEnabled && (btn.isClickable || hasAction)
    }

    // ─────────────────────────────────────────────────────────────────
    // 수신번호 검증
    // compose 창이 열린 직후 수신자 필드를 읽어 예상 번호와 비교한다.
    // 숫자 끝 9자리가 일치하지 않으면 false 반환 → 발송 중단.
    // ─────────────────────────────────────────────────────────────────

    private fun verifyRecipient(root: AccessibilityNodeInfo, expectedPhone: String): Boolean {
        val recipientIds = listOf(
            "$PKG_SAMSUNG:id/recipient_edit",
            "$PKG_SAMSUNG:id/recipients_editor",
            "$PKG_SAMSUNG:id/recipient_phone_num",
            "$PKG_SAMSUNG:id/compose_recipients_text",
        )
        var detected: String? = null
        for (id in recipientIds) {
            val text = root.findAccessibilityNodeInfosByViewId(id)
                ?.firstOrNull()?.text?.toString()
            if (!text.isNullOrBlank()) { detected = text; break }
        }

        if (detected == null) {
            Log.w(TAG, "verifyRecipient: 수신자 필드 감지 안됨 — 검증 생략")
            return true  // 감지 불가 시 허용 (false-positive 방지)
        }

        val expectedDigits = expectedPhone.replace(Regex("[^0-9]"), "")
        val detectedDigits = detected.replace(Regex("[^0-9]"), "")

        // 끝 9자리 비교 (한국 번호: 010-XXXX-XXXX → 마지막 9자리)
        val match = expectedDigits.takeLast(9) == detectedDigits.takeLast(9)
        if (!match) {
            Log.e(TAG, "수신번호 불일치! 예상=$expectedDigits 감지=$detectedDigits")
            toast("❌ 수신번호 불일치!\n예상: $expectedPhone\n감지: $detected\n→ 발송 취소")
        } else {
            Log.d(TAG, "수신번호 검증 통과: $detected")
        }
        return match
    }

    // ─────────────────────────────────────────────────────────────────
    // 메시지 입력창 탐색
    // ─────────────────────────────────────────────────────────────────

    private fun findMessageInput(root: AccessibilityNodeInfo, pkg: String): AccessibilityNodeInfo? {
        val ids = listOf(
            "$PKG_SAMSUNG:id/message_edit_text",
            "$PKG_SAMSUNG:id/compose_message_text",
            "$PKG_SAMSUNG:id/message_input",
            "$PKG_SAMSUNG:id/input_message",
            "$PKG_SAMSUNG:id/chat_message_input",
            "$PKG_SAMSUNG:id/composer_message_input",
            "$PKG_CHAT_PLUS:id/chatMessageInputField",
            "$PKG_CHAT_PLUS:id/messageInputView",
            "$PKG_CHAT_PLUS:id/chatInputMessage",
            "$PKG_CHAT_PLUS:id/message_edit_text",
            "$PKG_GOOGLE:id/compose_message_text",
        )
        for (id in ids) {
            root.findAccessibilityNodeInfosByViewId(id)?.firstOrNull()?.let { return it }
        }
        for (hint in listOf("메시지 입력", "메시지를 입력하세요", "Text message", "Message")) {
            root.findAccessibilityNodeInfosByText(hint)
                ?.firstOrNull { it.className?.contains("EditText") == true }
                ?.let { return it }
        }
        return findFirstByClass(root, "EditText")
    }

    // ─────────────────────────────────────────────────────────────────
    // 전송 버튼 탐색
    // flagIncludeNotImportantViews 덕분에 Samsung "비중요" 마킹 버튼도 탐색
    // ─────────────────────────────────────────────────────────────────

    private fun findSendButton(root: AccessibilityNodeInfo, pkg: String): AccessibilityNodeInfo? {
        // 전략 1: 알려진 ID (clickable 또는 ACTION_CLICK 보유, 음성 메시지 제외)
        val idCandidates = listOf(
            "$PKG_SAMSUNG:id/send_button",
            "$PKG_SAMSUNG:id/send_button_icon",
            "$PKG_SAMSUNG:id/button_send",
            "$PKG_SAMSUNG:id/action_send",
            "$PKG_SAMSUNG:id/action_send_message",
            "$PKG_SAMSUNG:id/compose_send_button",
            "$PKG_SAMSUNG:id/editor_send_button",
            "$PKG_SAMSUNG:id/chat_send_button",
            "$PKG_SAMSUNG:id/record_button1",
            "$PKG_CHAT_PLUS:id/chatSendButton",
            "$PKG_CHAT_PLUS:id/send_button",
            "$PKG_CHAT_PLUS:id/sendButton",
            "$PKG_CHAT_PLUS:id/btn_send",
            "$PKG_CHAT_PLUS:id/chatMessageSendButton",
            "$PKG_CHAT_PLUS:id/input_send",
            "$PKG_GOOGLE:id/send_message_button",
        )
        for (id in idCandidates) {
            val node = root.findAccessibilityNodeInfosByViewId(id)
                ?.firstOrNull { n ->
                    val desc = n.contentDescription?.toString() ?: ""
                    val isVoice = desc.contains("음성") || desc.contains("voice", ignoreCase = true)
                    val hasAction = n.actionList.any { it.id == AccessibilityNodeInfo.ACTION_CLICK }
                    n.isEnabled && !isVoice && (n.isClickable || hasAction)
                }
            if (node != null) return node
        }

        // 전략 2: content-desc 완전 일치
        for (desc in listOf("전송", "보내기", "Send message", "메시지 전송", "Send")) {
            val node = root.findAccessibilityNodeInfosByText(desc)
                ?.firstOrNull { it.isEnabled && (it.isClickable || it.actionList.any { a -> a.id == AccessibilityNodeInfo.ACTION_CLICK }) }
            if (node != null) return node
        }

        // 전략 3: content-desc 부분 일치 재귀
        val byDesc = findByContentDescContains(
            root,
            keywords = listOf("전송", "보내기", "Send"),
            exclude  = listOf("안 됨", "failed", "음성", "voice"),
        )
        if (byDesc != null) return byDesc

        // 전략 4: ID에 "send" 포함된 활성 버튼 (가장 넓은 매칭)
        val allNodes = mutableListOf<AccessibilityNodeInfo>()
        collectAllNodes(root, allNodes)
        return allNodes.find { n ->
            val id  = n.viewIdResourceName ?: ""
            id.contains("send", ignoreCase = true) &&
            n.isEnabled &&
            (n.isClickable || n.actionList.any { it.id == AccessibilityNodeInfo.ACTION_CLICK }) &&
            !id.contains("icon", ignoreCase = true)
        }
    }

    // ─────────────────────────────────────────────────────────────────
    // RCS vs SMS 판별
    // ─────────────────────────────────────────────────────────────────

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
        return "sms"
    }

    // ─────────────────────────────────────────────────────────────────
    // 유틸리티
    // ─────────────────────────────────────────────────────────────────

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

    // ─────────────────────────────────────────────────────────────────
    // 종료 처리
    // ─────────────────────────────────────────────────────────────────

    private fun finalize(status: String, sendType: String?, error: String?) {
        timeoutRunnable?.let { handler.removeCallbacks(it) }
        val req = pending
        pending = null
        state = State.IDLE
        lastPkg = null
        textSetDone = false
        keyboardDismissed = false
        phase1Tried = false
        pasteAttempted = false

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
        finalize("failed", null, "접근성 서비스 인터럽트")
    }
}
