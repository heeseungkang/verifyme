package expo.modules.smsreceiver

import android.content.Context
import android.content.SharedPreferences
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

class SmsReceiverModule : Module() {

  companion object {
    private const val PREFS_NAME = "SmsReceiverConfig"
    private const val KEY_WEBHOOK_URL = "webhookUrl"
    private const val KEY_WEBHOOK_SECRET = "webhookSecret"

    fun getWebhookUrl(context: Context): String? =
      prefs(context).getString(KEY_WEBHOOK_URL, null)

    fun getWebhookSecret(context: Context): String? =
      prefs(context).getString(KEY_WEBHOOK_SECRET, null)

    private fun prefs(context: Context): SharedPreferences =
      context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
  }

  override fun definition() = ModuleDefinition {
    Name("SmsReceiverModule")

    Events("onSmsReceived")

    /**
     * 웹훅 URL과 시크릿을 SharedPreferences에 저장한다.
     * BroadcastReceiver가 앱 프로세스 없이도 이 값을 읽어 직접 HTTP POST를 수행한다.
     */
    Function("setWebhookConfig") { url: String, secret: String ->
      val ctx = appContext.reactContext ?: return@Function
      prefs(ctx).edit()
        .putString(KEY_WEBHOOK_URL, url)
        .putString(KEY_WEBHOOK_SECRET, secret)
        .apply()
    }

    Function("clearWebhookConfig") {
      val ctx = appContext.reactContext ?: return@Function
      prefs(ctx).edit().clear().apply()
    }
  }
}
