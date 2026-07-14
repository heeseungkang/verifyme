package kr.verifyme.rcssender.util

import android.content.Context
import android.content.SharedPreferences
import javax.crypto.Mac
import javax.crypto.spec.SecretKeySpec

object DeviceAuth {
    private const val PREFS = "rcs_sender_prefs"

    fun getPrefs(ctx: Context): SharedPreferences =
        ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE)

    fun getServerUrl(ctx: Context): String =
        getPrefs(ctx).getString("server_url", "https://api.verify.me.kr") ?: "https://api.verify.me.kr"

    fun getDeviceId(ctx: Context): String =
        getPrefs(ctx).getString("device_id", "") ?: ""

    fun getSecret(ctx: Context): String =
        getPrefs(ctx).getString("device_secret", "") ?: ""

    fun isConfigured(ctx: Context): Boolean {
        val id = getDeviceId(ctx)
        val secret = getSecret(ctx)
        return id.isNotBlank() && secret.isNotBlank()
    }

    /**
     * HMAC-SHA256 서명 생성.
     * 헤더: X-Signature: sha256=<hex>
     * 헤더: X-Device-Id: <device_id>
     */
    fun sign(secret: String, payload: String): String {
        val mac = Mac.getInstance("HmacSHA256")
        mac.init(SecretKeySpec(secret.toByteArray(Charsets.UTF_8), "HmacSHA256"))
        val raw = mac.doFinal(payload.toByteArray(Charsets.UTF_8))
        return "sha256=" + raw.joinToString("") { "%02x".format(it) }
    }
}
