package kr.verifyme.rcssender.util

import android.content.ContentResolver
import android.net.Uri
import android.util.Log
import java.util.Calendar

/**
 * 발신 메시지 중복 확인 유틸리티.
 *
 * 확인 순서:
 *  1. content://sms  — 표준 SMS + 삼성 메시지(일부 RCS 포함)
 *  2. content://mms  — MMS 형식으로 저장된 RCS (Samsung Chat+ 일부)
 *  3. Samsung Chat+ 전용 URI (com.samsung.rcs.im.mcs)
 *
 * READ_SMS 권한이 없으면 false 반환(안전하게 통과).
 */
object SentMessageChecker {

    private const val TAG = "SentMsgChecker"

    private val URI_SMS = Uri.parse("content://sms")
    private val URI_MMS = Uri.parse("content://mms")

    private val RCS_URIS = listOf(
        "content://com.samsung.rcs.im.mcs/message",
        "content://chat-messages",
    )

    fun normalizePhone(phone: String): String {
        val digits = phone.replace(Regex("[^0-9+]"), "")
        return if (digits.startsWith("+82")) "0" + digits.removePrefix("+82") else digits
    }

    /**
     * 오늘 자정 이후 [phone]에게 [message]와 동일한 내용을 발송했으면 true.
     * content://sms + MMS + Samsung RCS DB 순서로 확인.
     */
    fun hasSentTodayTo(cr: ContentResolver, phone: String, message: String): Boolean {
        val midnight = Calendar.getInstance().apply {
            set(Calendar.HOUR_OF_DAY, 0)
            set(Calendar.MINUTE, 0)
            set(Calendar.SECOND, 0)
            set(Calendar.MILLISECOND, 0)
        }.timeInMillis

        val normalized = normalizePhone(phone)
        val trimMsg = message.trim()

        return hasSentViaSmsDb(cr, normalized, trimMsg, midnight) ||
               hasSentViaRcsDb(cr, normalized, trimMsg, midnight)
    }

    /**
     * 최근 [withinMs] ms 이내에 [phone]에게 [message]가 발송됐으면 true.
     * 발송 직후 검증용.
     */
    fun hasSentRecently(
        cr: ContentResolver,
        phone: String,
        message: String,
        withinMs: Long = 90_000L,
    ): Boolean {
        val since = System.currentTimeMillis() - withinMs
        val normalized = normalizePhone(phone)
        val trimMsg = message.trim()

        return hasSentViaSmsDb(cr, normalized, trimMsg, since) ||
               hasSentViaRcsDb(cr, normalized, trimMsg, since)
    }

    // ──────────────────────────────────────────────────────────────────
    // 내부 구현
    // ──────────────────────────────────────────────────────────────────

    /** content://sms type=2 (발신) 조회 */
    private fun hasSentViaSmsDb(
        cr: ContentResolver,
        normalizedPhone: String,
        trimMessage: String,
        sinceMs: Long,
    ): Boolean {
        return try {
            cr.query(
                URI_SMS,
                arrayOf("address", "body", "subject"),
                "date >= ? AND type = 2",
                arrayOf(sinceMs.toString()),
                "date DESC"
            )?.use { cursor ->
                while (cursor.moveToNext()) {
                    val address = cursor.getString(0) ?: continue
                    var body = cursor.getString(1) ?: ""
                    if (body.isEmpty()) body = cursor.getString(2) ?: ""
                    if (normalizePhone(address) == normalizedPhone &&
                        body.trim() == trimMessage) {
                        Log.i(TAG, "SMS DB 중복 발견 (content://sms type=2)")
                        return true
                    }
                }
                false
            } ?: false
        } catch (e: SecurityException) {
            Log.w(TAG, "READ_SMS 권한 없음 — SMS 중복 체크 생략")
            false
        } catch (e: Exception) {
            Log.w(TAG, "SMS DB 조회 오류: ${e.message}")
            false
        }
    }

    /**
     * Samsung Chat+/RCS 발신 이력 확인.
     * Samsung은 RCS 메시지를 MMS 형식 또는 전용 DB에 저장한다.
     *  - content://mms: msg_box=2(Sent)
     *  - Samsung 전용 RCS URI
     */
    private fun hasSentViaRcsDb(
        cr: ContentResolver,
        normalizedPhone: String,
        trimMessage: String,
        sinceMs: Long,
    ): Boolean {
        if (hasSentViaMmsDb(cr, normalizedPhone, trimMessage, sinceMs)) return true
        for (uriStr in RCS_URIS) {
            if (hasSentViaSamsungRcs(cr, uriStr, normalizedPhone, trimMessage, sinceMs)) return true
        }
        return false
    }

    /** content://mms msg_box=2(Sent) 조회 — Samsung Chat+ RCS가 MMS로 저장될 때 */
    private fun hasSentViaMmsDb(
        cr: ContentResolver,
        normalizedPhone: String,
        trimMessage: String,
        sinceMs: Long,
    ): Boolean {
        return try {
            // MMS에서 발신(msg_box=2) 조회 — 수신 시각은 밀리초가 아닌 초 단위일 수 있음
            val sinceSeconds = sinceMs / 1000
            val mmsCursor = cr.query(
                URI_MMS,
                arrayOf("_id", "date"),
                "date >= ? AND msg_box = 2",
                arrayOf(sinceSeconds.toString()),
                "date DESC"
            ) ?: return false

            mmsCursor.use { c ->
                while (c.moveToNext()) {
                    val mmsId = c.getLong(0)
                    // MMS 수신자 확인
                    val addrUri = Uri.parse("content://mms/$mmsId/addr")
                    val addrCursor = try {
                        cr.query(addrUri, arrayOf("address", "type"), "type = 151", null, null)
                    } catch (_: Exception) { null } ?: continue
                    var addrMatch = false
                    addrCursor.use { ac ->
                        while (ac.moveToNext()) {
                            val addr = ac.getString(0) ?: continue
                            if (normalizePhone(addr) == normalizedPhone) { addrMatch = true; break }
                        }
                    }
                    if (!addrMatch) continue
                    // MMS 본문 확인
                    val partUri = Uri.parse("content://mms/part")
                    val partCursor = try {
                        cr.query(partUri, arrayOf("text"), "mid = ? AND ct = 'text/plain'",
                            arrayOf(mmsId.toString()), null)
                    } catch (_: Exception) { null } ?: continue
                    var bodyMatch = false
                    partCursor.use { pc ->
                        while (pc.moveToNext()) {
                            val text = pc.getString(0) ?: continue
                            if (text.trim() == trimMessage) { bodyMatch = true; break }
                        }
                    }
                    if (bodyMatch) {
                        Log.i(TAG, "MMS DB 중복 발견 (content://mms msg_box=2)")
                        return true
                    }
                }
            }
            false
        } catch (e: Exception) {
            Log.d(TAG, "MMS DB 조회 실패: ${e.message}")
            false
        }
    }

    /** Samsung 전용 RCS content provider 조회 */
    private fun hasSentViaSamsungRcs(
        cr: ContentResolver,
        uriStr: String,
        normalizedPhone: String,
        trimMessage: String,
        sinceMs: Long,
    ): Boolean {
        return try {
            cr.query(
                Uri.parse(uriStr),
                arrayOf("address", "body", "date", "type"),
                "date >= ? AND type = 2",
                arrayOf(sinceMs.toString()),
                "date DESC"
            )?.use { cursor ->
                while (cursor.moveToNext()) {
                    val address = cursor.getString(0) ?: continue
                    val body = cursor.getString(1) ?: ""
                    if (normalizePhone(address) == normalizedPhone &&
                        body.trim() == trimMessage) {
                        Log.i(TAG, "Samsung RCS DB 중복 발견 ($uriStr)")
                        return true
                    }
                }
                false
            } ?: false
        } catch (e: Exception) {
            Log.d(TAG, "Samsung RCS 조회 실패 ($uriStr): ${e.message}")
            false
        }
    }
}
