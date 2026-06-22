package expo.modules.smsreceiver

import android.Manifest
import android.content.pm.PackageManager
import androidx.core.content.ContextCompat
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

class SmsReceiverModule : Module() {

  companion object {
    private var instance: SmsReceiverModule? = null

    fun emitSmsReceived(from: String, body: String, receivedAt: String) {
      instance?.sendEvent(
        "onSmsReceived",
        mapOf("from" to from, "body" to body, "receivedAt" to receivedAt)
      )
    }
  }

  override fun definition() = ModuleDefinition {
    Name("SmsReceiverModule")

    Events("onSmsReceived")

    Function("startListening") {
      instance = this@SmsReceiverModule
      val ctx = appContext.reactContext ?: return@Function
      val granted = ContextCompat.checkSelfPermission(ctx, Manifest.permission.RECEIVE_SMS) ==
        PackageManager.PERMISSION_GRANTED
      if (!granted) {
        throw Exception("RECEIVE_SMS permission not granted. Request permission first.")
      }
    }

    Function("stopListening") {
      if (instance === this@SmsReceiverModule) {
        instance = null
      }
    }

    OnDestroy {
      if (instance === this@SmsReceiverModule) {
        instance = null
      }
    }
  }
}
