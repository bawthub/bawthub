package com.bawthub.app

import android.app.Activity
import android.content.Intent
import android.content.pm.PackageInfo
import android.content.pm.PackageManager
import java.security.MessageDigest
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
 * The app icon's "Update app" shortcut: asks the server the app is on which
 * app build it offers (`/api/shell/app`), then the main server if that one has
 * none to give (TASK-4235). A newer build than this one is downloaded and
 * handed to Android's installer. The requests carry the web view's cookies, so
 * each server sees the sign-in the app has there.
 */
object Updater {
    private const val TAG = "BawtHubUpdater"

    @Volatile private var running = false

    /** What a server said about the app build it offers. */
    internal sealed interface Answer {
        /** [certs]: the signing certificates it may have; empty from a server that doesn't say. */
        data class Offer(val versionCode: Long, val name: String, val certs: List<String>) : Answer
        object NoApp : Answer
        object SignedOut : Answer
        data class Failed(val why: String) : Answer
    }

    /**
     * The first of [servers] that offers an app, with its offer. When none does,
     * the first one's answer, unless it simply has no app: then the last one's.
     */
    internal fun <S> pick(servers: List<S>, ask: (S) -> Answer): Pair<S, Answer> {
        var told: Pair<S, Answer>? = null
        for (server in servers) {
            val answer = ask(server)
            if (answer is Answer.Offer) return server to answer
            if (told == null || told.second is Answer.NoApp) told = server to answer
        }
        return told!!
    }

    /** What to say when the server's app is no newer than this phone's; null when it is newer. */
    internal fun upToDate(offered: Long, installed: Long, installedName: String?): String? =
        if (offered > installed) null else "The app is up to date ($installedName)."

    fun check(activity: MainActivity) {
        if (running) return
        val current = Servers.current(activity)
        if (current.url.isEmpty()) return toast(activity, "Enter your server address first.")
        running = true
        toast(activity, "Checking for an update…")
        Thread {
            try {
                val servers = listOf(current, Servers.list(activity).first()).distinctBy { it.url }
                val (server, answer) = pick(servers) { ask(it.url) }
                when (answer) {
                    is Answer.Offer -> install(activity, server, answer)
                    Answer.NoApp -> toast(activity, "This server has no app download.")
                    Answer.SignedOut -> signIn(activity, server)
                    is Answer.Failed -> toast(activity, "Couldn't check ${server.name} for an update (${answer.why}).")
                }
            } catch (e: Exception) {
                Log.w(TAG, "update failed", e)
                toast(activity, "Couldn't update: ${e.message ?: "network error"}")
            } finally {
                running = false
            }
        }.start()
    }

    private fun ask(base: String): Answer = try {
        open("$base/api/shell/app").use { c ->
            val status = c.responseCode
            when {
                status == 200 -> offer(JSONObject(c.inputStream.bufferedReader().use { it.readText() }))
                status == 404 -> Answer.NoApp
                isSignedOut(status) -> Answer.SignedOut
                else -> Answer.Failed("error $status")
            }
        }
    } catch (e: Exception) {
        Log.w(TAG, "no answer from $base", e)
        Answer.Failed("no answer")
    }

    private fun offer(info: JSONObject): Answer {
        if (!info.optBoolean("available")) return Answer.NoApp
        val code = info.optLong("versionCode")
        val certs = info.optJSONArray("certSha256")
        return Answer.Offer(code, info.optString("versionName").ifEmpty { code.toString() },
            (0 until (certs?.length() ?: 0)).map { certs!!.optString(it) })
    }

    /** Opens the app's sign-in for the server it is on; another server has to be switched to first. */
    private fun signIn(activity: MainActivity, server: Servers.Server) {
        val host = Uri.parse(server.url).host
        if (server.url != Servers.current(activity).url) {
            return toast(activity, "The update is on ${server.name} ($host). Switch to it and sign in, then choose Update app again.")
        }
        toast(activity, "Sign in to $host, then choose Update app again.")
        activity.runOnUiThread { activity.openSignIn() }
    }

    private fun install(activity: MainActivity, server: Servers.Server, offer: Answer.Offer) {
        val (offered, name, certs) = offer
        val pkg = activity.packageManager.getPackageInfo(activity.packageName, 0)
        upToDate(offered, versionCode(pkg), pkg.versionName)?.let { return toast(activity, it) }
        // TASK-3057: a server's own build and the published general app are signed
        // differently; Android rejects an update signed by another key.
        if (certs.isNotEmpty() && installedCertSha256(activity).none { it in certs }) {
            return toast(activity, "This server offers a differently signed app. Uninstall this one to switch.")
        }

        toast(activity, "Downloading $name…")
        val dir = File(activity.cacheDir, "updates").apply { mkdirs() }
        dir.listFiles()?.forEach { it.delete() }
        val apk = File(dir, "bawthub-$offered.apk")
        open("${server.url}/api/shell/app/download").use { c ->
            if (isSignedOut(c.responseCode)) return signIn(activity, server)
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

    private fun versionCode(pkg: PackageInfo): Long =
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) pkg.longVersionCode
        else @Suppress("DEPRECATION") pkg.versionCode.toLong()

    /** This app's signing certificates as upper-case colon hex, like app.json's certSha256. */
    private fun installedCertSha256(activity: Activity): Set<String> {
        val sigs = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
            val info = activity.packageManager.getPackageInfo(activity.packageName, PackageManager.GET_SIGNING_CERTIFICATES)
            info.signingInfo?.apkContentsSigners?.toList().orEmpty()
        } else {
            @Suppress("DEPRECATION")
            activity.packageManager.getPackageInfo(activity.packageName, PackageManager.GET_SIGNATURES).signatures?.toList().orEmpty()
        }
        return sigs.map { sig ->
            MessageDigest.getInstance("SHA-256").digest(sig.toByteArray()).joinToString(":") { "%02X".format(it) }
        }.toSet()
    }

    private fun toast(activity: Activity, text: String) {
        activity.runOnUiThread { Toast.makeText(activity, text, if (text.length > 40) Toast.LENGTH_LONG else Toast.LENGTH_SHORT).show() }
    }
}
