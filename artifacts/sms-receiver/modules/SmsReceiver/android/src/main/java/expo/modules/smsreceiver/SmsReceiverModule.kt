package expo.modules.smsreceiver

import android.content.Context
import android.content.SharedPreferences
import androidx.work.Constraints
import androidx.work.ExistingPeriodicWorkPolicy
import androidx.work.NetworkType
import androidx.work.PeriodicWorkRequestBuilder
import androidx.work.WorkManager
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.util.concurrent.TimeUnit

class SmsReceiverModule : Module() {

  companion object {
    private const val PREFS_NAME = "SmsReceiverConfig"
    const val KEY_WEBHOOK_URL = "webhookUrl"
    const val KEY_WEBHOOK_SECRET = "webhookSecret"
    const val KEY_DEVICE_ID = "deviceId"
    private const val HEARTBEAT_WORK_NAME = "sms_receiver_heartbeat"

    fun getWebhookUrl(context: Context): String? =
      prefs(context).getString(KEY_WEBHOOK_URL, null)

    fun getWebhookSecret(context: Context): String? =
      prefs(context).getString(KEY_WEBHOOK_SECRET, null)

    fun getDeviceId(context: Context): String? =
      prefs(context).getString(KEY_DEVICE_ID, null)

    private fun prefs(context: Context): SharedPreferences =
      context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
  }

  override fun definition() = ModuleDefinition {
    Name("SmsReceiverModule")

    Events("onSmsReceived")

    /**
     * 웹훅 URL과 시크릿을 SharedPreferences에 저장한다.
     * BroadcastReceiver가 앱이 종료된 상태에서도 이 값을 읽어 HTTP POST를 수행한다.
     */
    Function("setWebhookConfig") { url: String, secret: String ->
      val ctx = appContext.reactContext ?: return@Function
      prefs(ctx).edit()
        .putString(KEY_WEBHOOK_URL, url)
        .putString(KEY_WEBHOOK_SECRET, secret)
        .apply()
    }

    /**
     * 웹훅 URL, 시크릿, 기기 UUID를 함께 저장하고 하트비트 WorkManager 작업을 예약한다.
     * 기기 UUID는 X-Device-Id 헤더로 전송돼 서버가 빠르게 기기를 식별하게 한다.
     * 하트비트는 15분마다 실행돼 lastSeenAt을 갱신한다 (WorkManager 최소 주기).
     */
    Function("setFullConfig") { url: String, secret: String, deviceId: String ->
      val ctx = appContext.reactContext ?: return@Function
      prefs(ctx).edit()
        .putString(KEY_WEBHOOK_URL, url)
        .putString(KEY_WEBHOOK_SECRET, secret)
        .putString(KEY_DEVICE_ID, deviceId)
        .apply()
      scheduleHeartbeat(ctx)
    }

    Function("clearWebhookConfig") {
      val ctx = appContext.reactContext ?: return@Function
      prefs(ctx).edit().clear().apply()
      WorkManager.getInstance(ctx).cancelUniqueWork(HEARTBEAT_WORK_NAME)
    }
  }

  private fun scheduleHeartbeat(context: Context) {
    val constraints = Constraints.Builder()
      .setRequiredNetworkType(NetworkType.CONNECTED)
      .build()

    val request = PeriodicWorkRequestBuilder<HeartbeatWorker>(15, TimeUnit.MINUTES)
      .setConstraints(constraints)
      .build()

    WorkManager.getInstance(context).enqueueUniquePeriodicWork(
      HEARTBEAT_WORK_NAME,
      ExistingPeriodicWorkPolicy.UPDATE,
      request,
    )
  }
}
