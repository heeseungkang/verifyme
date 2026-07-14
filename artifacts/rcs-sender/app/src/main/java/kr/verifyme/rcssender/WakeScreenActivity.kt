package kr.verifyme.rcssender

import android.app.Activity
import android.os.Bundle
import android.util.Log
import android.view.WindowManager

/**
 * 화면 꺼짐 상태에서 발송을 위해 화면을 켜는 투명 액티비티.
 *
 * Android 8.1+(API 27) 방식:
 *   setShowWhenLocked(true)  — 잠금 화면 위에 표시
 *   setTurnScreenOn(true)    — 화면 켜기 (FULL_WAKE_LOCK 대체)
 *   FLAG_KEEP_SCREEN_ON      — 발송 완료까지 화면 유지
 *
 * 사용법:
 *   시작: startActivity(Intent(ctx, WakeScreenActivity::class.java))
 *   종료: WakeScreenActivity.finishWake()
 */
class WakeScreenActivity : Activity() {

    companion object {
        private const val TAG = "WakeScreenActivity"

        @Volatile
        var instance: WakeScreenActivity? = null
            private set

        fun finishWake() {
            instance?.runOnUiThread {
                try {
                    instance?.finish()
                } catch (e: Exception) {
                    Log.w(TAG, "finishWake error: ${e.message}")
                }
            }
        }
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        instance = this

        setShowWhenLocked(true)
        setTurnScreenOn(true)

        window.addFlags(
            WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON or
            WindowManager.LayoutParams.FLAG_DISMISS_KEYGUARD,
        )

        Log.i(TAG, "WakeScreenActivity created — screen turning on")
    }

    override fun onDestroy() {
        if (instance === this) instance = null
        Log.i(TAG, "WakeScreenActivity destroyed")
        super.onDestroy()
    }
}
