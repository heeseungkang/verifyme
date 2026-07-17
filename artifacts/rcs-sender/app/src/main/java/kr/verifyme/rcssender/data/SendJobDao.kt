package kr.verifyme.rcssender.data

import androidx.room.*
import kotlinx.coroutines.flow.Flow

@Dao
interface SendJobDao {
    @Insert(onConflict = OnConflictStrategy.REPLACE)
    suspend fun insert(job: SendJobEntity)

    /** 동일 jobId가 이미 있으면 무시 (중복 삽입 방지) */
    @Insert(onConflict = OnConflictStrategy.IGNORE)
    suspend fun insertIfAbsent(job: SendJobEntity)

    @Update
    suspend fun update(job: SendJobEntity)

    /** 실패 건 최상단 → 나머지 최신순 */
    @Query("""
        SELECT * FROM send_jobs
        ORDER BY
          CASE WHEN localStatus = 'failed' THEN 0 ELSE 1 END ASC,
          createdAt DESC
        LIMIT 300
    """)
    fun observeAll(): Flow<List<SendJobEntity>>

    @Query("""
        SELECT * FROM send_jobs
        ORDER BY
          CASE WHEN localStatus = 'failed' THEN 0 ELSE 1 END ASC,
          createdAt DESC
        LIMIT 300
    """)
    suspend fun getAll(): List<SendJobEntity>

    @Query("SELECT * FROM send_jobs WHERE jobId = :jobId LIMIT 1")
    suspend fun getByJobId(jobId: String): SendJobEntity?

    @Query("UPDATE send_jobs SET localStatus = :status, sendType = :sendType, errorMessage = :errorMessage, sentAt = :sentAt WHERE jobId = :jobId")
    suspend fun updateStatus(jobId: String, status: String, sendType: String?, errorMessage: String?, sentAt: java.util.Date?)

    @Query("SELECT COUNT(*) FROM send_jobs WHERE localStatus IN ('submitted', 'confirmed') AND sentAt >= :since")
    suspend fun countSentSince(since: java.util.Date): Int

    @Query("SELECT COUNT(*) FROM send_jobs WHERE localStatus = 'failed' AND createdAt >= :since")
    suspend fun countFailedSince(since: java.util.Date): Int

    @Query("SELECT COUNT(*) FROM send_jobs WHERE createdAt >= :since")
    suspend fun countTotalSince(since: java.util.Date): Int

    @Query("DELETE FROM send_jobs WHERE createdAt < :cutoff")
    suspend fun deleteOlderThan(cutoff: java.util.Date): Int

    @Query("""
        SELECT COUNT(*) FROM send_jobs
        WHERE recipient = :recipient
          AND message   = :message
          AND localStatus IN ('sending', 'submitted', 'confirmed', 'sent')
          AND createdAt >= :since
    """)
    suspend fun countRecentSent(recipient: String, message: String, since: java.util.Date): Int

    @Query("""
        SELECT * FROM send_jobs
        WHERE localStatus IN ('submitted', 'confirmed', 'sent')
          AND createdAt >= :since
    """)
    suspend fun getSuccessfullySentSince(since: java.util.Date): List<SendJobEntity>

    /** 발송 대기 중인 건 전체 (서비스 재시작 시 채널 재주입용) */
    @Query("SELECT * FROM send_jobs WHERE localStatus = 'queued' ORDER BY createdAt ASC")
    suspend fun getQueuedJobs(): List<SendJobEntity>

    /** 서비스 강제 종료로 'sending' 상태에 멈춘 건을 'queued'로 초기화 */
    @Query("UPDATE send_jobs SET localStatus = 'queued' WHERE localStatus = 'sending'")
    suspend fun resetSendingToQueued(): Int

    /** 일괄 재발송용 — 현재 실패 상태인 건 전체 */
    @Query("SELECT * FROM send_jobs WHERE localStatus = 'failed' ORDER BY createdAt ASC")
    suspend fun getFailedJobs(): List<SendJobEntity>
}
