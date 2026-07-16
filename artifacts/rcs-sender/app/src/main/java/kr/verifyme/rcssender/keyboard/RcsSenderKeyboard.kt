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
 *   3. AccessibilityService.forceClickSendButton() 으로 전송 버튼 직접 클릭
 *      (performEditorAction(SEND)는 Samsung Messages에서 실제 전송이 안 되는 버그 있음)
 *   4. 전송 완료 확인: 300ms 후 텍스트 필드가 비워졌으면 성공, 아니면 재시도
 *
 * ★ 키보드 자동 전환 금지 ★
 *   switchToPreviousInputMethod() 자동 호출 시 삼성 키보드가 활성 IME가 되어
 *   이후 Samsung Messages 열 때도 삼성 키보드가 표시됨.
 *   다른 앱에서는 "다른 키보드" 버튼으로 수동 전환만 허용.
 */
class RcsSenderKeyboard : InputMethodService() {

    companion object {
        private const val TAG = "RcsKeyboard"

        const val PREFS_NAME  = "rcs_keyboard_prefs"
        const val KEY_MESSAGE = "pending_message"
        const val KEY_JOB_ID  = "pending_job_id"
        const val KEY_READY   = "pending_ready"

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

        if (currentPkg !in SAMSUNG_PKGS) return

        val prefs   = getSharedPreferences(PREFS_NAME, MODE_PRIVATE)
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
    // 전송 실행 (공개 API)
    //
    // 수정: performEditorAction(IME_ACTION_SEND)는 Samsung Messages에서
    //      true를 반환해도 실제 전송이 안 되는 버그가 있음.
    //      → AccessibilityService.forceClickSendButton()으로 대체.
    //      → 300ms 후 텍스트 필드가 비워졌으면 성공, 아니면 재시도(1회).
    // ────────────────────────────────────────────────────────────────

    fun triggerSend() {
        val ic = currentInputConnection
        if (ic == null) {
            Log.w(TAG, "No InputConnection → AccessibilityService 직접 클릭")
            toast("⌨️ 키보드: 접근성 서비스로 전송 시도")
            RcsSendAccessibilityService.instance?.forceClickSendButton()
            return
        }

        val prefs   = getSharedPreferences(PREFS_NAME, MODE_PRIVATE)
        val message = prefs.getString(KEY_MESSAGE, null)

        // Step 1: 텍스트 주입 (필드가 비어 있고 pending 메시지가 있는 경우)
        if (!message.isNullOrBlank()) {
            val existing = ic.getTextBeforeCursor(5000, 0)?.toString() ?: ""
            if (existing.isBlank()) {
                ic.commitText(message, 1)
                Log.i(TAG, "commitText: ${message.length}자 주입")
                toast("⌨️ 키보드: 텍스트 주입 완료")
            } else {
                Log.i(TAG, "필드에 텍스트 있음 (len=${existing.length}) — 주입 생략")
                toast("⌨️ 키보드: 기존 텍스트 유지")
            }
        }

        // Step 2: 400ms 후 AccessibilityService로 전송 버튼 클릭
        //         (IME_ACTION_SEND는 Samsung Messages에서 신뢰할 수 없음)
        handler.postDelayed({
            attemptSendClick(isRetry = false)
        }, 400L)
    }

    private fun attemptSendClick(isRetry: Boolean) {
        val ic = currentInputConnection

        // 접근성 서비스로 버튼 클릭
        val a11y = RcsSendAccessibilityService.instance
        if (a11y == null) {
            // 접근성 서비스 없음 → IME_ACTION_SEND 폴백 (마지막 수단)
            val sent = ic?.performEditorAction(EditorInfo.IME_ACTION_SEND) ?: false
            Log.w(TAG, "접근성 없음 → performEditorAction=$sent")
            toast(if (sent) "✅ IME_ACTION_SEND 전송" else "❌ 접근성 서비스 비활성 — 발송 불가")
            if (sent) clearPending()
            return
        }

        a11y.forceClickSendButton()

        // Step 3: 600ms 후 텍스트 필드가 비워졌는지 확인
        handler.postDelayed({
            val fieldText = ic?.getTextBeforeCursor(5000, 0)?.toString() ?: ""
            if (fieldText.isBlank()) {
                // 필드가 비워짐 → 전송 성공
                Log.i(TAG, "필드 비워짐 → 전송 성공 확인")
                toast("✅ 키보드: 전송 완료")
                clearPending()
            } else if (!isRetry) {
                // 아직 텍스트 남아있음 → 1회 재시도
                Log.w(TAG, "필드에 텍스트 남아있음 → 1회 재시도")
                toast("⌨️ 키보드: 재시도 중...")
                handler.postDelayed({ attemptSendClick(isRetry = true) }, 500L)
            } else {
                // 재시도 후에도 실패
                Log.e(TAG, "재시도 후에도 전송 실패 — 전송 버튼 비활성 상태일 수 있음")
                toast("⚠️ 전송 실패 — 내용 확인 후 다시 누르세요")
            }
        }, 600L)
    }

    // ────────────────────────────────────────────────────────────────
    // 내부 유틸
    // ────────────────────────────────────────────────────────────────

    fun clearPending() {
        getSharedPreferences(PREFS_NAME, MODE_PRIVATE).edit()
            .remove(KEY_MESSAGE)
            .remove(KEY_JOB_ID)
            .putBoolean(KEY_READY, false)
            .apply()
    }

    private fun updateKeyboardUI() {
        val root      = window?.window?.decorView ?: return
        val tvStatus  = root.findViewById<TextView>(R.id.tv_status)   ?: return
        val btnSend   = root.findViewById<Button>(R.id.btn_send)       ?: return
        val btnSwitch = root.findViewById<Button>(R.id.btn_switch_keyboard) ?: return

        val inSamsung = currentPkg in SAMSUNG_PKGS
        if (inSamsung) {
            tvStatus.text        = "✈️ RCS 자동발송 대기 중..."
            btnSend.visibility   = View.VISIBLE
            btnSwitch.visibility = View.GONE
        } else {
            tvStatus.text        = "⌨️ RCS 발송기 키보드 (자동발송 전용)\n다른 앱에서 타이핑이 필요하면 아래 버튼으로 전환하세요"
            btnSend.visibility   = View.GONE
            btnSwitch.visibility = View.VISIBLE
        }
    }

    private fun toast(msg: String) {
        Log.i(TAG, "[TOAST] $msg")
        handler.post { Toast.makeText(applicationContext, msg, Toast.LENGTH_SHORT).show() }
    }
}
