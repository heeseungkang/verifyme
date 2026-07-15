package kr.verifyme.rcssender.network

import android.content.Context
import android.util.Log
import com.google.gson.Gson
import com.google.gson.reflect.TypeToken
import kr.verifyme.rcssender.util.DeviceAuth
import kr.verifyme.rcssender.util.PollLogger
import okhttp3.*
import java.util.concurrent.TimeUnit

data class DotnameSmsJob(
    val id: String = "",
    val to: String,
    val text: String,
    val published: String = "0",
)

class DotnamePollClient(private val ctx: Context) {

    companion object {
        private const val TAG = "DotnamePoll"
        private const val BASE_URL = "https://www.dotname.co.kr/sendsms.php"
    }

    private val gson = Gson()
    private val http = OkHttpClient.Builder()
        .connectTimeout(20, TimeUnit.SECONDS)
        .readTimeout(20, TimeUnit.SECONDS)
        .build()

    /**
     * dotname 서버에서 대기 중인 발송 목록을 가져옵니다.
     * GET https://www.dotname.co.kr/sendsms.php?dotname=<id>
     * 응답: [{"to":"01012345678","text":"메시지 내용"}, ...]
     */
    suspend fun fetchPendingJobs(): List<DotnameSmsJob> =
        kotlinx.coroutines.withContext(kotlinx.coroutines.Dispatchers.IO) {
            val id = DeviceAuth.getDotnameId(ctx)
            if (id.isBlank()) {
                Log.w(TAG, "Dotname ID not configured")
                return@withContext emptyList()
            }

            val url = "$BASE_URL?dotname=${id}"
            Log.d(TAG, "Polling: $url")
            PollLogger.log("📡 폴링: $url")

            val resp = try {
                http.newCall(Request.Builder().url(url).get().build()).execute()
            } catch (e: Exception) {
                Log.w(TAG, "Network error: ${e.message}")
                PollLogger.log("❌ 네트워크 오류: ${e.message}")
                return@withContext emptyList<DotnameSmsJob>()
            }

            if (!resp.isSuccessful) {
                Log.w(TAG, "HTTP ${resp.code}")
                PollLogger.log("❌ HTTP ${resp.code} 응답 오류")
                resp.close()
                return@withContext emptyList<DotnameSmsJob>()
            }

            val body = resp.body?.string() ?: run { resp.close(); return@withContext emptyList<DotnameSmsJob>() }
            resp.close()

            return@withContext try {
                val type = object : TypeToken<List<DotnameSmsJob>>() {}.type
                val list: List<DotnameSmsJob>? = gson.fromJson(body, type)
                val result = list ?: emptyList()
                Log.i(TAG, "Fetched ${result.size} pending jobs")
                PollLogger.log("📥 수신: ${result.size}건")
                result
            } catch (e: Exception) {
                Log.w(TAG, "Parse error: ${e.message} | body=$body")
                PollLogger.log("❌ 파싱 오류: ${e.message}")
                emptyList()
            }
        }
}
