package com.bawthub.app

import android.content.Context
import android.content.Intent
import android.content.pm.ApplicationInfo
import android.net.Uri
import android.provider.Settings
import android.webkit.WebView

/**
 * TASK-3318: makes the app scriptable for tests.
 *
 * `bawthub://open/chat/<bot>` (or `/avatar/<bot>`) opens that bot's page on
 * the app's own server without saving it as the user's last bot, e.g.
 * `adb shell am start -a android.intent.action.VIEW -d 'bawthub://open/avatar/somebot'`.
 *
 * WebView contents debugging (Chrome DevTools over `adb forward`) is on only
 * for a debug build or while the device has USB or wireless debugging on, so
 * a phone without developer access exposes nothing.
 */
object DeepLink {
    const val SCHEME = "bawthub"
    const val HOST = "open"

    /** The page URL for [intent] on [server], or null when it isn't a valid open link. */
    fun target(intent: Intent?, server: Uri): String? {
        if (intent?.action != Intent.ACTION_VIEW) return null
        val data = intent.data ?: return null
        if (data.scheme != SCHEME || data.host != HOST) return null
        val path = data.encodedPath?.takeIf { it.isNotEmpty() } ?: "/"
        return url(server, path)
    }

    /**
     * A bot's chat (or one of its threads) or avatar page, nothing else. A segment
     * is a plain slug or id: no escapes, and it can't start with a dot, so "." and
     * ".." (which the WebView would fold into /chat/ or /avatar/) never match.
     */
    private const val SEG = "[A-Za-z0-9_~-][A-Za-z0-9._~-]*"
    private val PAGE = Regex("^/(chat/$SEG(/$SEG)?|avatar/$SEG)/?$")

    /** Whether a link from another app may open [path]. */
    fun allows(path: String): Boolean = PAGE.matches(path) && ".." !in path

    /**
     * [server]'s origin plus a bot's chat or avatar [path]; null for any other page.
     * Opened with `remember=0` (the bot isn't saved as the user's last bot), so a
     * link from another app can't change the user's settings; any query is dropped.
     */
    fun url(server: Uri, path: String): String? {
        if (!allows(path)) return null
        return "${server.scheme}://${server.encodedAuthority}$path?remember=0"
    }

    fun applyDebugging(context: Context) {
        val debugBuild = (context.applicationInfo.flags and ApplicationInfo.FLAG_DEBUGGABLE) != 0
        WebView.setWebContentsDebuggingEnabled(debugBuild || adbOn(context))
    }

    /**
     * USB debugging (ADB_ENABLED) or wireless debugging ("adb_wifi_enabled", not
     * in the public API; unreadable reads as off). Either means someone with
     * developer access to this phone can already drive it over adb.
     */
    private fun adbOn(context: Context): Boolean {
        val resolver = context.contentResolver
        fun on(key: String) = try { Settings.Global.getInt(resolver, key, 0) == 1 } catch (_: Exception) { false }
        return on(Settings.Global.ADB_ENABLED) || on("adb_wifi_enabled")
    }
}
