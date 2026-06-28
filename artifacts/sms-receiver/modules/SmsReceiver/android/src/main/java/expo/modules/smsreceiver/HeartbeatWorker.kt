package expo.modules.smsreceiver

import android.content.Context
import android.util.Log
import androidx.work.Worker
import androidx.work.WorkerParameters
import java.io.OutputStream
import java.net.HttpURLConnection
import java.net.URL
import javax.crypto.Mac
import javax.crypto.spec.SecretKeySpec

/**
 * WorkManager 주기 작업 — 15분마다 실행되어 서버의 lastSeenAt을 갱신한다.
 *
 * 실제 SMS 수신이 없어도 이 하트비트가 전송되므로, 서버(및 관리자 화면)는
 * "SMS 없음"(정상 대기)과 "기기 오프라인"(진짜 장애)을 구분할 수 있게 된다.
 */
class HeartbeatWorker(appContext: Context, params: WorkerParameters) :
  Worker(appContext, params) {

  companion object {
    private const val TAG = "SmsHeartbeat"
    private const val CONNECT_TIMEOUT_MS = 10_000
    private const val READ_TIMEOUT_MS = 10_000
  }

  override fun doWork(): Result {
    val ctx = applicationContext
    val webhookUrl = SmsReceiverModule.getWebhookUrl(ctx) ?: run {
      Log.d(TAG, "Webhook URL not configured — skipping heartbeat")
      return Result.success()
    }
    val secret = SmsReceiverModule.getWebhookSecret(ctx)
    val deviceId = SmsReceiverModule.getDeviceId(ctx)

    val heartbeatUrl = deriveHeartbeatUrl(webhookUrl)

    return try {
      sendHeartbeat(heartbeatUrl, secret, deviceId)
      Log.d(TAG, "Heartbeat sent to $heartbeatUrl")
      Result.success()
    } catch (e: Exception) {
      Log.w(TAG, "Heartbeat failed: ${e.message}")
      Result.retry()
    }
  }

  /**
   * 웹훅 URL의 경로 끝(/webhook)을 (/heartbeat)으로 교체해 하트비트 엔드포인트를 도출한다.
   * 예: https://api.verify.me.kr/api/v1/sms/webhook → /api/v1/sms/heartbeat
   */
  private fun deriveHeartbeatUrl(webhookUrl: String): String =
    webhookUrl.replace(Regex("/sms/webhook$"), "/sms/heartbeat")

  private fun sendHeartbeat(url: String, secret: String?, deviceId: String?) {
    val ts = java.text.SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ss.SSS'Z'", java.util.Locale.US).apply {
      timeZone = java.util.TimeZone.getTimeZone("UTC")
    }.format(java.util.Date())
    val payload = """{"ts":"$ts"}"""
    val signature = if (!secret.isNullOrBlank()) hmacSha256(secret, payload) else "sha256=unsigned"

    val conn = URL(url).openConnection() as HttpURLConnection
    try {
      conn.requestMethod = "POST"
      conn.setRequestProperty("Content-Type", "application/json")
      conn.setRequestProperty("X-Signature", signature)
      if (!deviceId.isNullOrBlank()) {
        conn.setRequestProperty("X-Device-Id", deviceId)
      }
      conn.connectTimeout = CONNECT_TIMEOUT_MS
      conn.readTimeout = READ_TIMEOUT_MS
      conn.doOutput = true

      val payloadBytes = payload.toByteArray(Charsets.UTF_8)
      conn.setRequestProperty("Content-Length", payloadBytes.size.toString())
      conn.outputStream.use { os: OutputStream -> os.write(payloadBytes) }

      val code = conn.responseCode
      if (code >= 400) {
        throw Exception("HTTP $code")
      }
    } finally {
      conn.disconnect()
    }
  }

  private fun hmacSha256(secret: String, data: String): String {
    val mac = Mac.getInstance("HmacSHA256")
    mac.init(SecretKeySpec(secret.toByteArray(Charsets.UTF_8), "HmacSHA256"))
    val hex = mac.doFinal(data.toByteArray(Charsets.UTF_8))
      .joinToString("") { "%02x".format(it) }
    return "sha256=$hex"
  }
}
