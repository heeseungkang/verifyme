package kr.verifyme.rcssender.util

import android.content.Context
import android.net.Uri
import android.util.Log
import kotlinx.coroutines.delay

/**
 * Android SMS / MMS / Samsung RCS ContentProvider를 읽어
 * ① 중복 발송 방지 (발송 전 체크)
 * ② 발송 후 실제 전송 확인 (전송 직후 발송함에서 메시지 감지)
 *
 * READ_SMS 권한 없거나 쿼리 실패 시 false 반환 → 발송 허용 (안전 방향).
 *
 * 검색 대상 ContentProvider:
 *   - content://sms/sent        표준 SMS 발송함 (Samsung Messages RCS도 여기 기록됨)
 *   - content://mms-sms/        SMS + MMS 통합 뷰 (폴백)
 *
 * Samsung Messages는 RCS(Chat+) 메시지를 표준 content://sms/ DB에 함께 저장하므로
 * content://sms/sent 쿼리로 SMS·RCS 모두 검출 가능합니다.
 */
object SentMessageChecker {

    private const val TAG = "SentChecker"

    /** 오늘(자정 기준) 중복 방지 윈도우 */
    const val WINDOW_MS = 24 * 60 * 60 * 1_000L

    /** 발송 직전 최종 체크용 짧은 윈도우 — 10분 이내 동일 메시지 */
    const val SHORT_WINDOW_MS = 10 * 60 * 1_000L

    /**
     * 검색할 ContentProvider URI 목록.
     * SMS 발송함을 먼저 확인하고, 없으면 SMS+MMS 통합 뷰를 폴백으로 확인.
     */
    private val SENT_URIS = listOf(
        "content://sms/sent",   // 표준 SMS 발송함 (Samsung RCS 포함)
        "content://mms-sms/",   // SMS+MMS 통합 뷰 (폴백)
    )

    // ─────────────────────────────────────────────────────────────────────────
    // ① 중복 방지 — 발송 전 호출
    // ─────────────────────────────────────────────────────────────────────────

    /**
     * 최근 24시간 이내 동일 수신번호 + 동일 내용이 발송함에 있으면 true.
     * 배경 스레드에서 호출해야 한다 (ContentResolver 블로킹 쿼리).
     */
    fun wasSentRecently(ctx: Context, phone: String, message: String): Boolean {
        val since   = System.currentTimeMillis() - WINDOW_MS
        val tail    = normalizePhone(phone).takeLast(9)
        val trimmed = normalizeBody(message)
        val found = querySentBoxMultiUri(ctx, since, 500) { addr, body ->
            addr.endsWith(tail) && body == trimmed
        }
        if (found) Log.i(TAG, "wasSentRecently: 중복 감지 → 발송 건너뜀 (tail=$tail)")
        return found
    }

    /**
     * 오늘(자정 이후) 동일 수신번호 + 동일 내용이 발송함에 있으면 true.
     * 캘린더 날짜 기준이므로 자정 직후에도 어제 발송분은 허용.
     * SMS + RCS 발송함 모두 확인.
     */
    fun wasSentToday(ctx: Context, phone: String, message: String): Boolean {
        val midnight = todayMidnightMs()
        val tail     = normalizePhone(phone).takeLast(9)
        val trimmed  = normalizeBody(message)
        val found = querySentBoxMultiUri(ctx, midnight, 500) { addr, body ->
            addr.endsWith(tail) && body == trimmed
        }
        if (found) Log.i(TAG, "wasSentToday: 오늘 중복 감지 → 발송 건너뜀 (tail=$tail)")
        return found
    }

    /**
     * 발송 직전 최종 중복 확인 — 최근 [windowMs](기본 10분) 이내 동일 내용이
     * SMS·RCS 발송함에 있으면 true.
     *
     * 용도:
     *  - Race condition으로 채널에 중복 주입된 경우 마지막 방어선
     *  - 타임아웃 후 재시도 시 이미 발송된 메시지 검출
     *
     * 배경 스레드에서 호출해야 한다 (ContentResolver 블로킹 쿼리).
     */
    fun wasSentVeryRecently(
        ctx: Context,
        phone: String,
        message: String,
        windowMs: Long = SHORT_WINDOW_MS,
    ): Boolean {
        val since   = System.currentTimeMillis() - windowMs
        val tail    = normalizePhone(phone).takeLast(9)
        val trimmed = normalizeBody(message)
        val found = querySentBoxMultiUri(ctx, since, 200) { addr, body ->
            addr.endsWith(tail) && body == trimmed
        }
        if (found) Log.i(TAG, "wasSentVeryRecently: ${windowMs / 1000}s 이내 중복 감지 (tail=$tail)")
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
     * 전송 직후 SMS/RCS 발송함을 폴링하여 해당 메시지가 나타나면 true.
     * RCS 메시지는 발송함에 늦게 기록될 수 있어 최대 retries 번 재시도.
     * 코루틴 컨텍스트에서 호출해야 한다 (delay 사용).
     */
    suspend fun verifyInSentBox(
        ctx: Context,
        phone: String,
        message: String,
        retries: Int = 3,
        intervalMs: Long = 800L,
    ): Boolean {
        val since   = System.currentTimeMillis() - 120_000L  // 발송 전 2분 이내
        val tail    = normalizePhone(phone).takeLast(9)
        val trimmed = normalizeBody(message)

        repeat(retries) { attempt ->
            if (attempt > 0) delay(intervalMs)
            val found = querySentBoxMultiUri(ctx, since, 100) { addr, body ->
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
    // 내부 — 다중 URI 쿼리
    // ─────────────────────────────────────────────────────────────────────────

    /**
     * SENT_URIS 목록을 순서대로 시도하여 하나라도 true를 반환하면 즉시 종료.
     * 각 URI는 SecurityException / UnsupportedOperationException에 대비해 try-catch 처리.
     */
    private fun querySentBoxMultiUri(
        ctx: Context,
        sinceMs: Long,
        limit: Int,
        predicate: (addr: String, body: String) -> Boolean,
    ): Boolean {
        for (uriStr in SENT_URIS) {
            try {
                if (querySentBox(ctx, uriStr, sinceMs, limit, predicate)) return true
            } catch (e: SecurityException) {
                Log.d(TAG, "접근 권한 없음: $uriStr")
            } catch (e: Exception) {
                Log.d(TAG, "쿼리 실패($uriStr): ${e.message}")
            }
        }
        return false
    }

    private fun querySentBox(
        ctx: Context,
        uriStr: String,
        sinceMs: Long,
        limit: Int,
        predicate: (addr: String, body: String) -> Boolean,
    ): Boolean {
        return ctx.contentResolver.query(
            Uri.parse(uriStr),
            arrayOf("address", "body", "date"),
            "date > ?",
            arrayOf(sinceMs.toString()),
            "date DESC LIMIT $limit",
        )?.use { cursor ->
            val ia = cursor.getColumnIndex("address")
            val ib = cursor.getColumnIndex("body")
            if (ia < 0 || ib < 0) return@use false
            while (cursor.moveToNext()) {
                val addr = cursor.getString(ia)
                    ?.replace(Regex("[^0-9]"), "") ?: continue
                val body = cursor.getString(ib)?.let { normalizeBody(it) } ?: continue
                if (predicate(addr, body)) return true
            }
            false
        } ?: false
    }

    // ─────────────────────────────────────────────────────────────────────────
    // 정규화 헬퍼
    // ─────────────────────────────────────────────────────────────────────────

    fun normalizePhone(phone: String): String {
        val digits = phone.replace(Regex("[^0-9+]"), "")
        return if (digits.startsWith("+82")) "0" + digits.removePrefix("+82") else digits
    }

    /** 메시지 본문 정규화: 앞뒤 공백 제거 + 연속 공백을 단일 공백으로 축약 */
    fun normalizeBody(text: String): String =
        text.trim().replace(Regex("\\s+"), " ")
}
