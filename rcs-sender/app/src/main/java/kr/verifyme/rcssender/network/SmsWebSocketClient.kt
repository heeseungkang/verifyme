package kr.verifyme.rcssender.network

import android.content.Context
import android.util.Log
import com.google.gson.Gson
import com.google.gson.JsonObject
import kr.verifyme.rcssender.util.DeviceAuth
import okhttp3.*
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean

typealias OnJobReceived = (SendJob) -> Unit
typealias OnPollNow = () -> Unit

/**
 * WebSocket 클라이언트 — 서버와 상시 연결을 유지해 job push를 수신한다.
 * 연결이 끊기면 지수 백오프로 재연결한다.
 * 서버가 push하면 onJobReceived 또는 onPollNow 콜백이 호출된다.
 */
class SmsWebSocketClient(
    private val ctx: Context,
    private val onJobReceived: OnJobReceived,
    private val onPollNow: OnPollNow,
) {
    companion object { private const val TAG = "SmsWsClient" }

    private val gson = Gson()
    private val http = OkHttpClient.Builder()
        .pingInterval(25, TimeUnit.SECONDS)
        .connectTimeout(15, TimeUnit.SECONDS)
        .readTimeout(0, TimeUnit.SECONDS)  // WebSocket은 무기한 대기
        .build()

    private var webSocket: WebSocket? = null
    private val running = AtomicBoolean(false)
    private var retryDelayMs = 3_000L

    fun start() {
        if (!running.compareAndSet(false, true)) return
        connect()
    }

    fun stop() {
        running.set(false)
        webSocket?.close(1000, "Service stopped")
        webSocket = null
    }

    private fun wsUrl(): String {
        val base = DeviceAuth.getServerUrl(ctx).trimEnd('/')
            .replace("https://", "wss://")
            .replace("http://", "ws://")
        return "$base/api/ws/sms-device"
    }

    private fun connect() {
        if (!running.get()) return
        val req = Request.Builder().url(wsUrl()).build()
        webSocket = http.newWebSocket(req, object : WebSocketListener() {
            override fun onOpen(ws: WebSocket, response: Response) {
                Log.i(TAG, "WebSocket connected")
                retryDelayMs = 3_000L
                // 인증 메시지 전송
                val auth = JsonObject().apply {
                    addProperty("type", "auth")
                    addProperty("device_id", DeviceAuth.getDeviceId(ctx))
                    addProperty("secret", DeviceAuth.getSecret(ctx))
                }
                ws.send(gson.toJson(auth))
            }

            override fun onMessage(ws: WebSocket, text: String) {
                try {
                    val msg = gson.fromJson(text, JsonObject::class.java)
                    when (msg.get("type")?.asString) {
                        "ping" -> ws.send("""{"type":"pong"}""")
                        "auth_ok" -> Log.i(TAG, "WS authenticated")
                        "poll_now" -> {
                            Log.d(TAG, "WS poll_now received")
                            onPollNow()
                        }
                        "job" -> {
                            val payload = msg.getAsJsonObject("payload")
                            val job = gson.fromJson(payload, SendJob::class.java)
                            Log.i(TAG, "WS job received: ${job.job_id}")
                            // ack 전송
                            ws.send("""{"type":"ack","job_id":"${job.job_id}"}""")
                            onJobReceived(job)
                        }
                    }
                } catch (e: Exception) {
                    Log.w(TAG, "WS message parse error: ${e.message}")
                }
            }

            override fun onFailure(ws: WebSocket, t: Throwable, response: Response?) {
                Log.w(TAG, "WS failure: ${t.message}, retry in ${retryDelayMs}ms")
                scheduleReconnect()
            }

            override fun onClosed(ws: WebSocket, code: Int, reason: String) {
                Log.i(TAG, "WS closed: $code $reason")
                if (running.get()) scheduleReconnect()
            }
        })
    }

    private fun scheduleReconnect() {
        if (!running.get()) return
        android.os.Handler(android.os.Looper.getMainLooper()).postDelayed({
            if (running.get()) {
                Log.i(TAG, "WS reconnecting...")
                connect()
            }
        }, retryDelayMs)
        retryDelayMs = minOf(retryDelayMs * 2, 60_000L)
    }
}
