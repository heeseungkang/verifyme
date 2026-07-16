package kr.verifyme.rcssender.util

import android.Manifest
import android.content.Context
import android.content.pm.PackageManager
import android.net.Uri
import android.util.Log
import androidx.core.content.ContextCompat

/**
 * 기기의 실제 발송함(content://sms, type=2)을 조회한다.
 *
 * 삼성 기기는 채팅+(RCS) 발신 메시지도 표준 Telephony DB(content://sms)에
 * type=2로 기록하므로, SMS/RCS 모두 이 방법으로 발송 여부를 확인할 수 있다.
 * (SMS 수신기 앱의 content://sms 조회 방식과 동일한 접근)
 */
object SentBoxReader {

    private const val TAG = "SentBoxReader"
    private val URI_SMS = Uri.parse("content://sms")

    /** 발신함 type 값: 2=발신완료, 5=발송실패, 6=발송중(큐) */
    private const val TYPE_SENT = 2

    fun hasReadSmsPermission(ctx: Context): Boolean =
        ContextCompat.checkSelfPermission(ctx, Manifest.permission.READ_SMS) ==
            PackageManager.PERMISSION_GRANTED

    /** 전화번호 정규화: 숫자만 남기고 +82 → 0 변환 후 끝 9자리 반환 */
    private fun phoneKey(phone: String): String {
        var digits = phone.replace(Regex("[^0-9+]"), "")
        if (digits.startsWith("+82")) digits = "0" + digits.removePrefix("+82")
        digits = digits.replace(Regex("[^0-9]"), "")
        return digits.takeLast(9)
    }

    /** 본문 정규화: 앞뒤 공백 제거 + 연속 공백/줄바꿈 단일화 */
    private fun bodyKey(body: String): String =
        body.trim().replace(Regex("\\s+"), " ")

    /**
     * since(epoch ms) 이후 동일 수신자+동일 내용으로 발송 완료된 메시지가
     * 기기 발송함에 존재하는지 확인.
     *
     * @return true=발송 기록 있음, false=없음, null=READ_SMS 권한 없음(확인 불가)
     */
    fun wasSentSince(ctx: Context, phone: String, message: String, since: Long): Boolean? {
        if (!hasReadSmsPermission(ctx)) {
            Log.w(TAG, "READ_SMS 권한 없음 — 발송함 확인 생략")
            return null
        }
        val targetPhone = phoneKey(phone)
        val targetBody  = bodyKey(message)
        try {
            ctx.contentResolver.query(
                URI_SMS,
                arrayOf("address", "body", "date", "type"),
                "date >= ? AND type = ?",
                arrayOf(since.toString(), TYPE_SENT.toString()),
                "date DESC",
            )?.use { c ->
                val idxAddr = c.getColumnIndex("address")
                val idxBody = c.getColumnIndex("body")
                while (c.moveToNext()) {
                    val addr = if (idxAddr >= 0) c.getString(idxAddr) ?: "" else ""
                    val body = if (idxBody >= 0) c.getString(idxBody) ?: "" else ""
                    if (phoneKey(addr) == targetPhone && bodyKey(body) == targetBody) {
                        return true
                    }
                }
            }
            return false
        } catch (e: SecurityException) {
            Log.w(TAG, "발송함 조회 SecurityException: ${e.message}")
            return null
        } catch (e: Exception) {
            Log.w(TAG, "발송함 조회 오류: ${e.message}")
            return null
        }
    }
}
