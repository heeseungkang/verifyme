package kr.verifyme.rcssender.util

import android.content.Context
import android.content.SharedPreferences
import javax.crypto.Mac
import javax.crypto.spec.SecretKeySpec

object DeviceAuth {
    private const val PREFS = "rcs_sender_prefs"

    fun getPrefs(ctx: Context): SharedPreferences =
        ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE)

    // ─── dotname 직접 폴링 ──────────────────────────────────────────────────

    fun getDotnameId(ctx: Context): String =
        getPrefs(ctx).getString("dotname_id", "") ?: ""

    fun setDotnameId(ctx: Context, id: String) {
        getPrefs(ctx).edit().putString("dotname_id", id.trim()).apply()
    }

    fun isDotnameConfigured(ctx: Context): Boolean = getDotnameId(ctx).isNotBlank()

    // ─── verify.me.kr Webhook push ─────────────────────────────────────────

    fun getServerUrl(ctx: Context): String =
        getPrefs(ctx).getString("server_url", "https://api.verify.me.kr") ?: "https://api.verify.me.kr"

    fun getDeviceId(ctx: Context): String =
        getPrefs(ctx).getString("device_id", "") ?: ""

    fun getSecret(ctx: Context): String =
        getPrefs(ctx).getString("device_secret", "") ?: ""

    fun setServerUrl(ctx: Context, url: String) {
        getPrefs(ctx).edit().putString("server_url", url.trim()).apply()
    }

    fun setDeviceId(ctx: Context, id: String) {
        getPrefs(ctx).edit().putString("device_id", id.trim()).apply()
    }

    fun setSecret(ctx: Context, secret: String) {
        getPrefs(ctx).edit().putString("device_secret", secret.trim()).apply()
    }

    fun isWebhookConfigured(ctx: Context): Boolean =
        getDeviceId(ctx).isNotBlank() && getSecret(ctx).isNotBlank()

    // ─── 공통 ──────────────────────────────────────────────────────────────

    /** dotname OR webhook 중 하나라도 설정되면 서비스 시작 가능 */
    fun isConfigured(ctx: Context): Boolean =
        isDotnameConfigured(ctx) || isWebhookConfigured(ctx)

    /** HMAC-SHA256 서명 (X-Signature 헤더용) */
    fun sign(secret: String, payload: String): String {
        val mac = Mac.getInstance("HmacSHA256")
        mac.init(SecretKeySpec(secret.toByteArray(Charsets.UTF_8), "HmacSHA256"))
        val raw = mac.doFinal(payload.toByteArray(Charsets.UTF_8))
        return "sha256=" + raw.joinToString("") { "%02x".format(it) }
    }
}
