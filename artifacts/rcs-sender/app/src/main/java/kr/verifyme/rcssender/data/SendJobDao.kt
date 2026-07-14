package kr.verifyme.rcssender.data

import androidx.room.*
import kotlinx.coroutines.flow.Flow

@Dao
interface SendJobDao {
    @Insert(onConflict = OnConflictStrategy.REPLACE)
    suspend fun insert(job: SendJobEntity)

    @Update
    suspend fun update(job: SendJobEntity)

    @Query("SELECT * FROM send_jobs ORDER BY createdAt DESC LIMIT 200")
    fun observeAll(): Flow<List<SendJobEntity>>

    @Query("SELECT * FROM send_jobs ORDER BY createdAt DESC LIMIT 200")
    suspend fun getAll(): List<SendJobEntity>

    @Query("UPDATE send_jobs SET localStatus = :status, sendType = :sendType, errorMessage = :errorMessage, sentAt = :sentAt WHERE jobId = :jobId")
    suspend fun updateStatus(jobId: String, status: String, sendType: String?, errorMessage: String?, sentAt: java.util.Date?)

    @Query("SELECT COUNT(*) FROM send_jobs WHERE localStatus IN ('sent', 'confirmed') AND sentAt >= :since")
    suspend fun countSentSince(since: java.util.Date): Int
}
