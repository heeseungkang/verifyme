package kr.verifyme.rcssender.network

import android.content.Context
import com.google.gson.Gson
import com.google.gson.JsonObject
import kr.verifyme.rcssender.util.DeviceAuth
import okhttp3.*
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.RequestBody.Companion.toRequestBody
import java.io.IOException
import java.util.concurrent.TimeUnit

data class SendJob(
    val job_id: String,
    val recipient: String,
    val message: String,
    val send_type: String?,
    val priority: String,
    val retry_count: Int,
    val max_retries: Int,
)

data class PollResponse(val job: SendJob?)

class ApiClient(private val ctx: Context) {
    private val gson = Gson()
    private val http = OkHttpClient.Builder()
        .connectTimeout(15, TimeUnit.SECONDS)
        .readTimeout(15, TimeUnit.SECONDS)
        .build()
    private val json = "application/json; charset=utf-8".toMediaType()

    private fun baseUrl() = DeviceAuth.getServerUrl(ctx).trimEnd('/')
    private fun deviceId() = DeviceAuth.getDeviceId(ctx)
    private fun secret() = DeviceAuth.getSecret(ctx)

    /** 발송 job 1건 가져오기 (REST 폴링 폴백용) */
    suspend fun pollJob(): SendJob? = kotlinx.coroutines.withContext(kotlinx.coroutines.Dispatchers.IO) {
        val payload = """{"ts":${System.currentTimeMillis()}}"""
        val sig = DeviceAuth.sign(secret(), payload)
        val req = Request.Builder()
            .url("${baseUrl()}/api/v1/sms/jobs/poll")
            .addHeader("X-Signature", sig)
            .addHeader("X-Device-Id", deviceId())
            .addHeader("Content-Type", "application/json")
            .post(payload.toRequestBody(json))
            .build()
        val resp = try { http.newCall(req).execute() } catch (e: IOException) { return@withContext null }
        if (!resp.isSuccessful) { resp.close(); return@withContext null }
        val body = resp.body?.string() ?: return@withContext null
        resp.close()
        val pollResp = try { gson.fromJson(body, PollResponse::class.java) } catch (e: Exception) { return@withContext null }
        pollResp.job
    }

    /** 발송 결과 보고 */
    suspend fun reportResult(
        jobId: String,
        status: String,
        sendType: String? = null,
        errorMessage: String? = null,
    ): Boolean = kotlinx.coroutines.withContext(kotlinx.coroutines.Dispatchers.IO) {
        val obj = JsonObject().apply {
            addProperty("status", status)
            if (sendType != null) addProperty("send_type", sendType)
            if (errorMessage != null) addProperty("error_message", errorMessage)
        }
        val payload = gson.toJson(obj)
        val sig = DeviceAuth.sign(secret(), payload)
        val req = Request.Builder()
            .url("${baseUrl()}/api/v1/sms/jobs/$jobId/result")
            .addHeader("X-Signature", sig)
            .addHeader("X-Device-Id", deviceId())
            .post(payload.toRequestBody(json))
            .build()
        val resp = try { http.newCall(req).execute() } catch (e: IOException) { return@withContext false }
        val ok = resp.isSuccessful
        resp.close()
        ok
    }
}
