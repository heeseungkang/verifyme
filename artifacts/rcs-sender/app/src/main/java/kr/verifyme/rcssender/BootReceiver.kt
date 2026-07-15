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
        Log.i("BootReceiver", "부팅 완료 — 서비스 시작 및 워치독 등록")
        try {
            context.startForegroundService(Intent(context, RcsPollingService::class.java))
        } catch (e: Exception) {
            Log.e("BootReceiver", "서비스 시작 실패: ${e.message}")
        }
        // 워치독 등록 (서비스가 죽어도 15분 안에 재시작)
        RcsPollingService.scheduleWatchdog(context)
    }
}
