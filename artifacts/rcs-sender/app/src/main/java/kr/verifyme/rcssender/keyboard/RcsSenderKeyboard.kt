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
 *
 * ★ 키보드 자동 전환 금지 정책 ★
 *   switchToPreviousInputMethod() 를 자동으로 호출하면 삼성 키보드가 활성 IME 로 바뀌고,
 *   그 이후 Samsung Messages 를 열 때도 삼성 키보드가 표시된다.
 *   따라서 어떤 앱에서든 자동 전환하지 않고, 필요 시 사용자가 버튼으로 수동 전환한다.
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

        // 다른 앱에서 사용자가 삼성 키보드로 수동 전환할 수 있는 버튼
        view.findViewById<Button>(R.id.btn_switch_keyboard).setOnClickListener {
            Log.i(TAG, "User requested keyboard switch")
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
        Log.i(TAG, "onStartInputView pkg=$currentPkg restarting=$restarting")

        updateKeyboardUI()

        // ★ 자동 switchToPreviousInputMethod() 호출 없음 ★
        // 어떤 앱이든 우리 키보드를 그대로 유지한다.
        // 삼성 키보드가 필요한 경우 사용자가 "다른 키보드" 버튼을 눌러 수동 전환.

        // Samsung Messages 가 아닌 앱 → pending 검사 없이 종료
        if (currentPkg !in SAMSUNG_PKGS) return

        // Samsung Messages 계열 → pending 메시지 확인
        val prefs = getSharedPreferences(PREFS_NAME, MODE_PRIVATE)
        val ready   = prefs.getBoolean(KEY_READY, false)
        val message = prefs.getString(KEY_MESSAGE, null)
        val jobId   = prefs.getString(KEY_JOB_ID, null)

        if (!ready || message.isNullOrBlank() || jobId.isNullOrBlank()) return

        Log.i(TAG, "Samsung Messages + pending job=$jobId → auto-send in 900ms")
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

            val actionSent = ic2.performEditorAction(EditorInfo.IME_ACTION_SEND)
            Log.i(TAG, "performEditorAction(IME_ACTION_SEND) = $actionSent")

            if (actionSent) {
                toast("✅ 키보드: IME_ACTION_SEND 전송!")
                clearPending()
            } else {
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

    /**
     * 현재 패키지에 따라 키보드 UI 갱신.
     * - Samsung Messages: "✈️ RCS 자동발송 대기 중..." + 전송 버튼 표시
     * - 그 외 앱: "⌨️ 다른 키보드가 필요하면 아래 버튼" + 전환 버튼 표시
     */
    private fun updateKeyboardUI() {
        val root = window?.window?.decorView ?: return
        val tvStatus   = root.findViewById<TextView>(R.id.tv_status) ?: return
        val btnSend    = root.findViewById<Button>(R.id.btn_send) ?: return
        val btnSwitch  = root.findViewById<Button>(R.id.btn_switch_keyboard) ?: return

        val inSamsung = currentPkg in SAMSUNG_PKGS
        if (inSamsung) {
            tvStatus.text = "✈️ RCS 자동발송 대기 중..."
            btnSend.visibility   = View.VISIBLE
            btnSwitch.visibility = View.GONE
        } else {
            tvStatus.text = "⌨️ RCS 발송기 키보드 (자동발송 전용)\n다른 앱에서 타이핑이 필요하면 아래 버튼으로 전환하세요"
            btnSend.visibility   = View.GONE
            btnSwitch.visibility = View.VISIBLE
        }
    }

    private fun toast(msg: String) {
        Log.i(TAG, "[TOAST] $msg")
        handler.post { Toast.makeText(applicationContext, msg, Toast.LENGTH_SHORT).show() }
    }
}
