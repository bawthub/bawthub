package com.bawthub.app

import android.app.Activity
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.util.Log
import android.webkit.CookieManager
import android.widget.Toast
import androidx.core.content.FileProvider
import org.json.JSONObject
import java.io.File
import java.net.HttpURLConnection
import java.net.URL

/**
 * The app icon's "Update app" shortcut: asks the main server which app
 * build it offers (`/api/shell/app`), and when that's newer than this one,
 * downloads it and hands it to Android's installer. The requests carry the
 * web view's cookies, so they're signed in the same way the app is.
 */
object Updater {
    private const val TAG = "BawtHubUpdater"

    @Volatile private var running = false

    fun check(activity: Activity) {
        if (running) return
        running = true
        // Always the main (production) server: a switched-to server such as dev
        // may serve no app build, and updates must come from one place.
        val server = Servers.list(activity).first()
        toast(activity, "Checking ${server.name} for an update…")
        Thread {
            try {
                run(activity, server.url)
            } catch (e: Exception) {
                Log.w(TAG, "update failed", e)
                toast(activity, "Couldn't update: ${e.message ?: "network error"}")
            } finally {
                running = false
            }
        }.start()
    }

    private fun run(activity: Activity, base: String) {
        val meta = open("$base/api/shell/app")
        val info = meta.use { c ->
            when (c.responseCode) {
                200 -> JSONObject(c.inputStream.bufferedReader().use { it.readText() })
                401, 403 -> return toast(activity, "Sign in to the app first, then try again.")
                else -> return toast(activity, "Couldn't check for an update (${c.responseCode}).")
            }
        }
        if (!info.optBoolean("available")) return toast(activity, "This server has no app download.")
        val offered = info.optLong("versionCode")
        val name = info.optString("versionName").ifEmpty { offered.toString() }
        val installed = installedVersionCode(activity)
        if (offered <= installed) return toast(activity, "The app is up to date ($name).")

        toast(activity, "Downloading $name…")
        val dir = File(activity.cacheDir, "updates").apply { mkdirs() }
        dir.listFiles()?.forEach { it.delete() }
        val apk = File(dir, "bawthub-$offered.apk")
        open("$base/api/shell/app/download").use { c ->
            if (c.responseCode != 200) return toast(activity, "Download failed (${c.responseCode}).")
            c.inputStream.use { input -> apk.outputStream().use { input.copyTo(it) } }
        }
        val uri = FileProvider.getUriForFile(activity, "${activity.packageName}.fileprovider", apk)
        val install = Intent(Intent.ACTION_VIEW)
            .setDataAndType(uri, "application/vnd.android.package-archive")
            .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_ACTIVITY_NEW_TASK)
        // Android asks once to allow installs from BawtHub, then shows its Install screen.
        activity.runOnUiThread { activity.startActivity(install) }
    }

    private fun open(url: String): HttpURLConnection =
        (URL(url).openConnection() as HttpURLConnection).apply {
            connectTimeout = 15_000
            readTimeout = 60_000
            instanceFollowRedirects = false
            CookieManager.getInstance().getCookie(url)?.let { setRequestProperty("Cookie", it) }
        }

    private inline fun <T> HttpURLConnection.use(block: (HttpURLConnection) -> T): T =
        try { block(this) } finally { disconnect() }

    private fun installedVersionCode(activity: Activity): Long {
        val info = activity.packageManager.getPackageInfo(activity.packageName, 0)
        return if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) info.longVersionCode
        else @Suppress("DEPRECATION") info.versionCode.toLong()
    }

    private fun toast(activity: Activity, text: String) {
        activity.runOnUiThread { Toast.makeText(activity, text, Toast.LENGTH_SHORT).show() }
    }
}
