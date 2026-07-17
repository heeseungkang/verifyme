package kr.verifyme.rcssender.data

import androidx.room.*
import kotlinx.coroutines.flow.Flow

@Dao
interface SendJobDao {
    @Insert(onConflict = OnConflictStrategy.REPLACE)
    suspend fun insert(job: SendJobEntity)

    @Update
    suspend fun update(job: SendJobEntity)

    @Query("SELECT * FROM send_jobs ORDER BY createdAt DESC LIMIT 300")
    fun observeAll(): Flow<List<SendJobEntity>>

    @Query("SELECT * FROM send_jobs ORDER BY createdAt DESC LIMIT 300")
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
}
