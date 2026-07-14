package kr.verifyme.rcssender.data

import androidx.room.Entity
import androidx.room.PrimaryKey
import java.util.Date

/**
 * 로컬 DB에 저장되는 발송 작업.
 * 서버에서 받아온 job을 발송 완료/실패 확인 후 이력으로 저장한다.
 */
@Entity(tableName = "send_jobs")
data class SendJobEntity(
    @PrimaryKey val jobId: String,
    val recipient: String,
    val message: String,
    val priority: String = "normal",
    val source: String? = null,
    /** queued | sending | submitted | confirmed | sent | failed */
    val localStatus: String = "queued",
    val sendType: String? = null,  // rcs | sms | unknown
    val errorMessage: String? = null,
    val createdAt: Date = Date(),
    val sentAt: Date? = null,
)
