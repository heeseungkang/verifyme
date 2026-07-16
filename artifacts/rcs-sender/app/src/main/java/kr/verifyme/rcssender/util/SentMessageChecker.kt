package kr.verifyme.rcssender.util

import android.content.ContentResolver
import android.net.Uri
import android.util.Log
import java.util.Calendar

/**
 * content://sms (삼성 메시지 / 채팅+ DB)를 직접 조회하여
 * 오늘 이미 발송된 메시지인지 확인한다.
 *
 * type = 2 → 발신 (sent)
 * type = 1 → 수신
 * type = 3 → 임시저장 (draft)
 *
 * 삼성 채팅+(RCS) 발송 후에도 이 DB에 type=2 레코드가 생성된다.
 * READ_SMS 권한이 없으면 조회 실패 → false 반환(안전하게 통과).
 */
object SentMessageChecker {

    private const val TAG = "SentMsgChecker"
    private val URI_SMS = Uri.parse("content://sms")

    /**
     * 오늘 자정 이후 [phone]에게 [message]와 동일한 내용을 발송했으면 true.
     * 권한이 없거나 조회 실패 시 false 반환.
     */
    fun hasSentTodayTo(cr: ContentResolver, phone: String, message: String): Boolean {
        val midnight = Calendar.getInstance().apply {
            set(Calendar.HOUR_OF_DAY, 0)
            set(Calendar.MINUTE, 0)
            set(Calendar.SECOND, 0)
            set(Calendar.MILLISECOND, 0)
        }.timeInMillis

        val normalizedTarget = normalizePhone(phone)
        val trimMessage = message.trim()

        return try {
            cr.query(
                URI_SMS,
                arrayOf("address", "body", "subject"),
                "date >= ? AND type = 2",
                arrayOf(midnight.toString()),
                "date DESC"
            )?.use { cursor ->
                while (cursor.moveToNext()) {
                    val address = cursor.getString(0) ?: continue
                    var body = cursor.getString(1) ?: ""
                    if (body.isEmpty()) body = cursor.getString(2) ?: ""
                    if (normalizePhone(address) == normalizedTarget &&
                        body.trim() == trimMessage) {
                        Log.i(TAG, "중복 발견 → content://sms 발신 이력 있음 (phone=$normalizedTarget)")
                        return true
                    }
                }
                false
            } ?: false
        } catch (e: SecurityException) {
            Log.w(TAG, "READ_SMS 권한 없음 — SMS 중복 체크 생략")
            false
        } catch (e: Exception) {
            Log.w(TAG, "hasSentTodayTo 오류: ${e.message}")
            false
        }
    }

    /**
     * 최근 [withinMs] ms 이내에 [phone]에게 [message]가 발송됐으면 true.
     * 발송 직후 검증용.
     */
    fun hasSentRecently(
        cr: ContentResolver,
        phone: String,
        message: String,
        withinMs: Long = 60_000L,
    ): Boolean {
        val since = System.currentTimeMillis() - withinMs
        val normalizedTarget = normalizePhone(phone)
        val trimMessage = message.trim()

        return try {
            cr.query(
                URI_SMS,
                arrayOf("address", "body", "subject"),
                "date >= ? AND type = 2",
                arrayOf(since.toString()),
                "date DESC"
            )?.use { cursor ->
                while (cursor.moveToNext()) {
                    val address = cursor.getString(0) ?: continue
                    var body = cursor.getString(1) ?: ""
                    if (body.isEmpty()) body = cursor.getString(2) ?: ""
                    if (normalizePhone(address) == normalizedTarget &&
                        body.trim() == trimMessage) {
                        return true
                    }
                }
                false
            } ?: false
        } catch (e: Exception) {
            Log.w(TAG, "hasSentRecently 오류: ${e.message}")
            false
        }
    }

    fun normalizePhone(phone: String): String {
        val digits = phone.replace(Regex("[^0-9+]"), "")
        return if (digits.startsWith("+82")) "0" + digits.removePrefix("+82") else digits
    }
}
