package kr.verifyme.rcssender

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.util.Log
import kr.verifyme.rcssender.service.RcsPollingService
import kr.verifyme.rcssender.util.DeviceAuth

class BootReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        if (Intent.ACTION_BOOT_COMPLETED != intent.action) return
        if (!DeviceAuth.isConfigured(context)) return
        Log.i("BootReceiver", "Boot completed — starting RcsPollingService")
        try {
            context.startForegroundService(Intent(context, RcsPollingService::class.java))
        } catch (e: Exception) {
            Log.e("BootReceiver", "Failed to start service: ${e.message}")
        }
    }
}
