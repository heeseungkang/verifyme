package kr.verifyme.rcssender.util

import android.content.Context
import android.content.SharedPreferences

object DeviceAuth {
    private const val PREFS = "rcs_sender_prefs"
    private const val KEY_DOTNAME_ID = "dotname_id"

    fun getPrefs(ctx: Context): SharedPreferences =
        ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE)

    fun getDotnameId(ctx: Context): String =
        getPrefs(ctx).getString(KEY_DOTNAME_ID, "") ?: ""

    fun setDotnameId(ctx: Context, id: String) {
        getPrefs(ctx).edit().putString(KEY_DOTNAME_ID, id.trim()).apply()
    }

    fun isConfigured(ctx: Context): Boolean =
        getDotnameId(ctx).isNotBlank()
}
