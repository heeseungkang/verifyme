package kr.verifyme.rcssender.util

import android.content.Context
import android.net.Uri
import android.util.Log
import kotlinx.coroutines.delay

/**
 * Android SMS ContentProvider(content://sms/sent)를 읽어
 * ① 중복 발송 방지 (24h 이내 동일 번호+내용 체크)
 * ② 발송 후 실제 전송 확인 (전송 직후 발송함에서 메시지 감지)
 *
 * READ_SMS 권한 없거나 쿼리 실패 시 false 반환 → 발송 허용 (안전 방향).
 */
object SentMessageChecker {

    private const val TAG = "SentChecker"
    const val WINDOW_MS = 24 * 60 * 60 * 1_000L   // 24시간 윈도우

    // ─────────────────────────────────────────────────────────────────────────
    // ① 중복 방지 — 발송 전 호출
    // ─────────────────────────────────────────────────────────────────────────

    /**
     * 최근 24시간 이내 동일 수신번호 + 동일 내용이 발송함에 있으면 true.
     * 배경 스레드에서 호출해야 한다 (ContentResolver 블로킹 쿼리).
     */
    fun wasSentRecently(ctx: Context, phone: String, message: String): Boolean {
        val since   = System.currentTimeMillis() - WINDOW_MS
        val tail    = normalizePhone(phone).takeLast(9)   // 끝 9자리 비교
        val trimmed = message.trim()
        val found = querySentBox(ctx, since, 500) { addr, body ->
            addr.endsWith(tail) && body == trimmed
        }
        if (found) Log.i(TAG, "wasSentRecently: 중복 감지 → 발송 건너뜀 (tail=$tail)")
        return found
    }

    /**
     * 오늘(자정 이후) 동일 수신번호 + 동일 내용이 발송함에 있으면 true.
     * 캘린더 날짜 기준이므로 자정 직후에도 어제 발송분을 허용.
     */
    fun wasSentToday(ctx: Context, phone: String, message: String): Boolean {
        val midnight = todayMidnightMs()
        val tail     = normalizePhone(phone).takeLast(9)
        val trimmed  = message.trim()
        val found = querySentBox(ctx, midnight, 500) { addr, body ->
            addr.endsWith(tail) && body == trimmed
        }
        if (found) Log.i(TAG, "wasSentToday: 오늘 중복 감지 → 발송 건너뜀 (tail=$tail)")
        return found
    }

    /** 오늘 자정(00:00:00.000)의 Unix 밀리초 */
    fun todayMidnightMs(): Long =
        java.util.Calendar.getInstance().apply {
            set(java.util.Calendar.HOUR_OF_DAY, 0)
            set(java.util.Calendar.MINUTE, 0)
            set(java.util.Calendar.SECOND, 0)
            set(java.util.Calendar.MILLISECOND, 0)
        }.timeInMillis

    // ─────────────────────────────────────────────────────────────────────────
    // ② 발송 확인 폴링 — 발송 직후 호출 (suspend)
    // ─────────────────────────────────────────────────────────────────────────

    /**
     * 전송 직후 SMS 발송함을 폴링하여 해당 메시지가 나타나면 true.
     * RCS 메시지는 발송함에 늦게 기록될 수 있어 최대 retries 번 재시도.
     * 코루틴 컨텍스트에서 호출해야 한다 (delay 사용).
     */
    suspend fun verifyInSentBox(
        ctx: Context,
        phone: String,
        message: String,
        retries: Int = 3,      // SMS 발송함 확인 최대 3회 (RCS는 여기 안 나타나므로 짧게)
        intervalMs: Long = 800L,
    ): Boolean {
        val since   = System.currentTimeMillis() - 120_000L  // 발송 전 2분 이내
        val tail    = normalizePhone(phone).takeLast(9)
        val trimmed = message.trim()

        repeat(retries) { attempt ->
            if (attempt > 0) delay(intervalMs)
            val found = querySentBox(ctx, since, 100) { addr, body ->
                addr.endsWith(tail) && body == trimmed
            }
            if (found) {
                Log.i(TAG, "verifyInSentBox: ✅ 발송함 확인 (attempt=${attempt + 1})")
                return true
            }
        }
        Log.w(TAG, "verifyInSentBox: ${retries}회 미확인 — submitted 처리")
        return false
    }

    // ─────────────────────────────────────────────────────────────────────────
    // 내부
    // ─────────────────────────────────────────────────────────────────────────

    private fun querySentBox(
        ctx: Context,
        sinceMs: Long,
        limit: Int,
        predicate: (addr: String, body: String) -> Boolean,
    ): Boolean {
        return try {
            ctx.contentResolver.query(
                Uri.parse("content://sms/sent"),
                arrayOf("address", "body", "date"),
                "date > ?",
                arrayOf(sinceMs.toString()),
                "date DESC LIMIT $limit",
            )?.use { cursor ->
                val ia = cursor.getColumnIndex("address")
                val ib = cursor.getColumnIndex("body")
                while (cursor.moveToNext()) {
                    val addr = cursor.getString(ia)
                        ?.replace(Regex("[^0-9]"), "") ?: continue
                    val body = cursor.getString(ib)?.trim() ?: continue
                    if (predicate(addr, body)) return true
                }
                false
            } ?: false
        } catch (e: Exception) {
            Log.w(TAG, "SMS 발송함 쿼리 실패: ${e.message}")
            false
        }
    }

    fun normalizePhone(phone: String): String {
        val digits = phone.replace(Regex("[^0-9+]"), "")
        return if (digits.startsWith("+82")) "0" + digits.removePrefix("+82") else digits
    }
}
