package expo.modules.smsreceiver

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.os.Build
import android.provider.Telephony
import android.telephony.SmsMessage
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import java.util.TimeZone

class SmsBroadcastReceiver : BroadcastReceiver() {

  override fun onReceive(context: Context, intent: Intent) {
    if (intent.action != Telephony.Sms.Intents.SMS_RECEIVED_ACTION) return

    val messages: Array<SmsMessage> = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.KITKAT) {
      Telephony.Sms.Intents.getMessagesFromIntent(intent)
    } else {
      @Suppress("DEPRECATION")
      val pdus = intent.extras?.get("pdus") as? Array<*> ?: return
      pdus.mapNotNull { pdu ->
        SmsMessage.createFromPdu(pdu as ByteArray)
      }.toTypedArray()
    }

    if (messages.isEmpty()) return

    val from = messages[0].displayOriginatingAddress ?: return
    val body = messages.joinToString("") { it.messageBody ?: "" }
    val receivedAt = isoNow()

    SmsReceiverModule.emitSmsReceived(from, body, receivedAt)
  }

  private fun isoNow(): String {
    val sdf = SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ss.SSS'Z'", Locale.US)
    sdf.timeZone = TimeZone.getTimeZone("UTC")
    return sdf.format(Date())
  }
}
