package kr.verifyme.rcssender.service

import android.content.Context
import android.content.Intent
import android.util.Log
import androidx.work.Worker
import androidx.work.WorkerParameters
import kr.verifyme.rcssender.util.DeviceAuth

/**
 * WorkManager 워치독 — 15분마다 RcsPollingService 생존 여부를 확인.
 * 서비스가 죽어있고 설정이 완료된 경우 포그라운드 서비스를 재시작한다.
 *
 * WorkManager는 Doze 모드·앱 강제 종료 이후에도 동작이 보장된다.
 */
class ServiceWatchdogWorker(ctx: Context, params: WorkerParameters) : Worker(ctx, params) {

    companion object { private const val TAG = "ServiceWatchdog" }

    override fun doWork(): Result {
        return try {
            if (!RcsPollingService.isRunning() && DeviceAuth.isConfigured(applicationContext)) {
                Log.i(TAG, "서비스 미실행 감지 → 재시작")
                applicationContext.startForegroundService(
                    Intent(applicationContext, RcsPollingService::class.java)
                )
            } else {
                Log.d(TAG, "서비스 정상 실행 중 — 조치 불필요")
            }
            Result.success()
        } catch (e: Exception) {
            Log.e(TAG, "워치독 오류: ${e.message}")
            Result.retry()
        }
    }
}
