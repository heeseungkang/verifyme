package kr.verifyme.rcssender.keyboard

import android.inputmethodservice.InputMethodService
import android.os.Handler
import android.os.Looper
import android.util.Log
import android.view.View
import android.view.inputmethod.EditorInfo
import android.widget.Button
import android.widget.TextView
import android.widget.Toast
import kr.verifyme.rcssender.R
import kr.verifyme.rcssender.service.RcsSendAccessibilityService

/**
 * RCS 자동발송 전용 키보드 (InputMethodService).
 *
 * 역할:
 *   1. Samsung Messages 작성 화면이 열리면 onStartInputView 에서 감지
 *   2. SharedPreferences 에 저장된 pending 메시지를 InputConnection.commitText() 로 주입
 *      (클립보드 불필요 — 실제 키입력과 동일하게 TextWatcher 가 발동 → 전송 버튼 활성화)
 *   3. performEditorAction(IME_ACTION_SEND) 로 전송 시도
 *   4. 실패 시 RcsSendAccessibilityService.triggerSendButtonClick() 폴백
 *   5. 전송 완료 후 이전 키보드로 복귀 (switchToPreviousInputMethod)
 *
 * 설정 방법 (최초 1회):
 *   설정 → 일반 관리 → 키보드 목록 및 기본값 → RCS 발송기 키보드 → 기본으로 설정
 *   또는 앱 내 "키보드 설정" 버튼으로 IME Picker 표시
 */
class RcsSenderKeyboard : InputMethodService() {

    companion object {
        private const val TAG = "RcsKeyboard"

        const val PREFS_NAME       = "rcs_keyboard_prefs"
        const val KEY_MESSAGE      = "pending_message"
        const val KEY_JOB_ID       = "pending_job_id"
        const val KEY_READY        = "pending_ready"

        /** 자동발송 로직을 적용할 삼성 메시지 계열 패키지 */
        private val SAMSUNG_PKGS = setOf(
            "com.samsung.android.messaging",
            "com.samsung.android.chat",
            "com.samsung.android.mms",
            "com.samsung.android.chatplus",
            "com.sec.android.app.messages",
        )

        /** 자체 앱 — 설정 화면 등에서 일반 키보드로 즉시 전환 */
        private const val OWN_PKG = "kr.verifyme.rcssender"

        @Volatile var instance: RcsSenderKeyboard? = null
            private set
    }

    private val handler = Handler(Looper.getMainLooper())
    private var currentPkg: String? = null
    private var autoSendScheduled = false

    // ────────────────────────────────────────────────────────────────
    // 생명주기
    // ────────────────────────────────────────────────────────────────

    override fun onCreate() {
        super.onCreate()
        instance = this
        Log.i(TAG, "RcsSenderKeyboard created")
    }

    override fun onDestroy() {
        instance = null
        handler.removeCallbacksAndMessages(null)
        super.onDestroy()
    }

    // ────────────────────────────────────────────────────────────────
    // 키보드 UI
    // ────────────────────────────────────────────────────────────────

    override fun onCreateInputView(): View {
        val view = layoutInflater.inflate(R.layout.keyboard_view, null)

        view.findViewById<Button>(R.id.btn_send).setOnClickListener {
            Log.i(TAG, "Manual send button pressed")
            triggerSend()
        }

        view.findViewById<Button>(R.id.btn_switch_keyboard).setOnClickListener {
            switchToPreviousInputMethod()
        }

        return view
    }

    // ────────────────────────────────────────────────────────────────
    // 입력창 포커스 감지
    // ────────────────────────────────────────────────────────────────

    override fun onStartInputView(editorInfo: EditorInfo?, restarting: Boolean) {
        super.onStartInputView(editorInfo, restarting)

        currentPkg = editorInfo?.packageName
        updateStatusText()

        // 자체 앱(설정 화면 등) → 일반 키보드로 즉시 전환하여 정상 타이핑 가능
        if (currentPkg == OWN_PKG) {
            switchToPreviousInputMethod()
            return
        }

        // 삼성 메시지 계열이 아닌 앱 → 키보드만 표시하고 자동발송 로직은 실행하지 않음
        if (currentPkg !in SAMSUNG_PKGS) return

        val prefs = getSharedPreferences(PREFS_NAME, MODE_PRIVATE)
        val ready   = prefs.getBoolean(KEY_READY, false)
        val message = prefs.getString(KEY_MESSAGE, null)
        val jobId   = prefs.getString(KEY_JOB_ID, null)

        if (!ready || message.isNullOrBlank() || jobId.isNullOrBlank()) return

        Log.i(TAG, "Samsung Messages + pending job=$jobId detected → auto-send in 900ms")
        toast("⌨️ 키보드: 자동 전송 준비")

        autoSendScheduled = true
        handler.postDelayed({
            autoSendScheduled = false
            triggerSend()
        }, 900L)
    }

    override fun onFinishInputView(finishingInput: Boolean) {
        super.onFinishInputView(finishingInput)
        if (autoSendScheduled) {
            handler.removeCallbacksAndMessages(null)
            autoSendScheduled = false
        }
    }

    // ────────────────────────────────────────────────────────────────
    // 전송 실행 — 공개 API (AccessibilityService 또는 자동에서 호출 가능)
    // ────────────────────────────────────────────────────────────────

    fun triggerSend() {
        val ic = currentInputConnection
        if (ic == null) {
            Log.w(TAG, "No InputConnection — cannot send")
            toast("❌ 키보드: InputConnection 없음")
            RcsSendAccessibilityService.instance?.triggerSendButtonClick()
            return
        }

        val prefs = getSharedPreferences(PREFS_NAME, MODE_PRIVATE)
        val message = prefs.getString(KEY_MESSAGE, null)

        // ── Step 1: 텍스트 주입 (아직 비어 있으면) ──────────────────
        if (!message.isNullOrBlank()) {
            val existing = ic.getTextBeforeCursor(5000, 0)?.toString() ?: ""
            if (existing.isBlank()) {
                // 필드가 비어 있음 → commitText 로 직접 주입
                ic.commitText(message, 1)
                Log.i(TAG, "commitText: injected ${message.length} chars")
                toast("⌨️ 키보드: 텍스트 주입 완료")
            } else {
                Log.i(TAG, "Field already has text (len=${existing.length}), skipping inject")
                toast("⌨️ 키보드: 기존 텍스트 유지")
            }
        }

        // ── Step 2: 전송 ────────────────────────────────────────────
        handler.postDelayed({
            val ic2 = currentInputConnection
            if (ic2 == null) {
                Log.w(TAG, "InputConnection lost before send")
                RcsSendAccessibilityService.instance?.triggerSendButtonClick()
                return@postDelayed
            }

            // IME_ACTION_SEND 시도
            val actionSent = ic2.performEditorAction(EditorInfo.IME_ACTION_SEND)
            Log.i(TAG, "performEditorAction(IME_ACTION_SEND) = $actionSent")

            if (actionSent) {
                toast("✅ 키보드: IME_ACTION_SEND 전송!")
                clearPending()
                // 이전 키보드로 복귀 (400ms 후)
                handler.postDelayed({ switchToPreviousInputMethod() }, 400L)
            } else {
                // 폴백: AccessibilityService 가 Samsung 전송 버튼 클릭
                Log.i(TAG, "IME_ACTION_SEND failed → Accessibility fallback")
                toast("⌨️ 키보드: 접근성 서비스 폴백")
                clearPending()
                RcsSendAccessibilityService.instance?.triggerSendButtonClick()
            }
        }, 400L)
    }

    // ────────────────────────────────────────────────────────────────
    // 내부 유틸
    // ────────────────────────────────────────────────────────────────

    private fun clearPending() {
        getSharedPreferences(PREFS_NAME, MODE_PRIVATE).edit()
            .remove(KEY_MESSAGE)
            .remove(KEY_JOB_ID)
            .putBoolean(KEY_READY, false)
            .apply()
    }

    private fun updateStatusText() {
        val view = window?.window?.decorView?.findViewById<TextView>(R.id.tv_status) ?: return
        val inSamsung = currentPkg in SAMSUNG_PKGS
        view.text = if (inSamsung) "✈️ RCS 자동발송 대기 중..." else "⌨️ RCS 발송기 키보드"
    }

    private fun toast(msg: String) {
        Log.i(TAG, "[TOAST] $msg")
        handler.post { Toast.makeText(applicationContext, msg, Toast.LENGTH_SHORT).show() }
    }
}
