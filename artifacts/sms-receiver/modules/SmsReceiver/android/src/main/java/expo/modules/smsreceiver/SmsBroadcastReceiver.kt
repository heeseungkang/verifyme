package expo.modules.smsreceiver

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.os.Build
import android.provider.Telephony
import android.telephony.SmsMessage
import android.util.Log
import java.io.OutputStream
import java.net.HttpURLConnection
import java.net.URL
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import java.util.TimeZone
import javax.crypto.Mac
import javax.crypto.spec.SecretKeySpec

/**
 * SMS_RECEIVED BroadcastReceiver
 *
 * 동작 원리:
 *  1. 수신 SMS를 감지한다 (앱이 백그라운드/종료 상태에서도 OS가 깨운다).
 *  2. SharedPreferences에서 웹훅 URL과 시크릿을 읽는다.
 *  3. HMAC-SHA256 서명을 계산해 서버에 직접 HTTP POST한다 — JS 브릿지 불필요.
 *  4. goAsync()로 수신기 실행 시간을 확장하고 백그라운드 스레드에서 네트워크 작업을 수행한다.
 */
class SmsBroadcastReceiver : BroadcastReceiver() {

  companion object {
    private const val TAG = "SmsReceiverBR"
    private const val CONNECT_TIMEOUT_MS = 8_000
    private const val READ_TIMEOUT_MS = 8_000
  }

  override fun onReceive(context: Context, intent: Intent) {
    if (intent.action != Telephony.Sms.Intents.SMS_RECEIVED_ACTION) return

    val messages: Array<SmsMessage> = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.KITKAT) {
      Telephony.Sms.Intents.getMessagesFromIntent(intent)
    } else {
      @Suppress("DEPRECATION")
      val pdus = intent.extras?.get("pdus") as? Array<*> ?: return
      pdus.mapNotNull { pdu -> SmsMessage.createFromPdu(pdu as ByteArray) }.toTypedArray()
    }

    if (messages.isEmpty()) return

    val from = messages[0].displayOriginatingAddress ?: return
    val body = messages.joinToString("") { it.messageBody ?: "" }
    val receivedAt = isoNow()

    val webhookUrl = SmsReceiverModule.getWebhookUrl(context)
    val webhookSecret = SmsReceiverModule.getWebhookSecret(context)
    val deviceId = SmsReceiverModule.getDeviceId(context)

    if (webhookUrl.isNullOrBlank()) {
      Log.w(TAG, "Webhook URL not configured — SMS dropped. Configure in app settings.")
      return
    }

    // goAsync()로 수신기의 제한 시간을 확장하고 별도 스레드에서 네트워크 요청 수행
    val pendingResult = goAsync()
    Thread {
      try {
        postToWebhook(webhookUrl, webhookSecret, deviceId, from, body, receivedAt)
      } catch (e: Exception) {
        Log.e(TAG, "Failed to forward SMS to webhook: ${e.message}", e)
      } finally {
        pendingResult.finish()
      }
    }.start()
  }

  private fun postToWebhook(
    webhookUrl: String,
    secret: String?,
    deviceId: String?,
    from: String,
    body: String,
    receivedAt: String,
  ) {
    val payload = """{"from":"${escape(from)}","body":"${escape(body)}","receivedAt":"$receivedAt"}"""
    val signature = if (!secret.isNullOrBlank()) hmacSha256(secret, payload) else "sha256=unsigned"

    val url = URL(webhookUrl)
    val conn = url.openConnection() as HttpURLConnection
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

      val responseCode = conn.responseCode
      Log.d(TAG, "Webhook POST $webhookUrl → HTTP $responseCode")
    } finally {
      conn.disconnect()
    }
  }

  private fun hmacSha256(secret: String, data: String): String {
    val mac = Mac.getInstance("HmacSHA256")
    mac.init(SecretKeySpec(secret.toByteArray(Charsets.UTF_8), "HmacSHA256"))
    val hashBytes = mac.doFinal(data.toByteArray(Charsets.UTF_8))
    val hex = hashBytes.joinToString("") { "%02x".format(it) }
    return "sha256=$hex"
  }

  /** JSON 문자열 이스케이프 (간단 구현: 큰따옴표·백슬래시·제어문자) */
  private fun escape(s: String): String = s
    .replace("\\", "\\\\")
    .replace("\"", "\\\"")
    .replace("\n", "\\n")
    .replace("\r", "\\r")
    .replace("\t", "\\t")

  private fun isoNow(): String {
    val sdf = SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ss.SSS'Z'", Locale.US)
    sdf.timeZone = TimeZone.getTimeZone("UTC")
    return sdf.format(Date())
  }
}
