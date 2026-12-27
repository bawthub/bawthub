package com.bawthub.app

import android.content.Context
import android.content.Intent
import android.net.Uri
import androidx.core.content.pm.ShortcutInfoCompat
import androidx.core.content.pm.ShortcutManagerCompat
import androidx.core.graphics.drawable.IconCompat
import com.getcapacitor.CapConfig
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.io.IOException
import java.net.HttpURLConnection
import java.net.URI
import java.net.URL

/**
 * The BawtHub servers this app can open: the one it was built for, plus any
 * extras named at build time (BAWTHUB_EXTRA_SERVERS, e.g. a dev install). The
 * choice is remembered; each activity builds its Capacitor config for it, so
 * only the chosen server's origin gets the native bridge.
 */
object Servers {
    data class Server(val name: String, val url: String)

    private const val PREFS = "bawthub.servers"
    private const val KEY = "url"

    private fun baseConfig(context: Context): JSONObject =
        JSONObject(context.assets.open("capacitor.config.json").bufferedReader().use { it.readText() })

    // TASK-3057: the published general app has no built-in server; the address
    // entered on its setup page (www/index.html) becomes its main server. Empty
    // until then, which loads the setup page.
    private const val ENTERED = "entered"

    /** Whether this build was made without a server (the published general app). */
    fun general(context: Context): Boolean =
        baseConfig(context).optJSONObject("server")?.optString("url").isNullOrEmpty()

    /** The https origin of an address typed on the setup page; null for anything else. */
    fun origin(address: String): String? {
        val uri = Uri.parse(address.trim().let { if ("://" in it) it else "https://$it" })
        val host = uri.host
        if (uri.scheme != "https" || host.isNullOrEmpty()) return null
        return "https://$host" + (if (uri.port > 0) ":${uri.port}" else "")
    }

    /**
     * False when [origin] answers, but not as BawtHub: once it is saved, the app
     * opens that site for good and never asks for an address again. A server that
     * can't be reached passes, since the setup page keeps trying it. Blocking.
     */
    fun mayBeBawtHub(origin: String): Boolean {
        val conn = URL("$origin/api/health").openConnection() as HttpURLConnection
        return try {
            conn.instanceFollowRedirects = false
            conn.connectTimeout = 8_000
            conn.readTimeout = 8_000
            answersLikeBawtHub(URL(origin).host, conn.responseCode, conn.contentType, conn.getHeaderField("Location"))
        } catch (_: IOException) {
            true
        } finally {
            conn.disconnect()
        }
    }

    /** What the health check's address answers: its JSON, a sign-in proxy's page, or an error that may pass. */
    internal fun answersLikeBawtHub(host: String, status: Int, type: String?, location: String?): Boolean = when (status) {
        in 200..299 -> type.orEmpty().startsWith("application/json")
        // A proxy's sign-in page is on this host or names it as the place to return to; www.<host> is neither.
        in 300..399 -> try {
            val to = URI("https://$host/").resolve(location.orEmpty())
            to.host == host || "${to.rawPath}?${to.rawQuery}".contains(host)
        } catch (_: IllegalArgumentException) {
            true
        }
        401, 403 -> true
        else -> status >= 500
    }

    /** Saves the general app's server, an [origin] from its setup page. */
    fun enter(context: Context, origin: String) {
        context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit()
            .putString(ENTERED, origin).putString(KEY, origin).apply()
    }

    fun list(context: Context): List<Server> {
        val json = baseConfig(context)
        val main = json.optJSONObject("server")?.optString("url").orEmpty().ifEmpty {
            context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).getString(ENTERED, null).orEmpty()
        }
        val extras = json.optJSONObject("plugins")?.optJSONObject("BawtHubShell")?.optJSONArray("servers") ?: JSONArray()
        val out = mutableListOf(Server("Main", main))
        for (i in 0 until extras.length()) {
            val s = extras.optJSONObject(i) ?: continue
            val url = s.optString("url")
            if (url.startsWith("https://") && out.none { it.url == url }) out += Server(s.optString("name", url), url)
        }
        return out
    }

    /** The chosen server; the built-in one when nothing (or something no longer offered) is saved. */
    fun current(context: Context): Server {
        val all = list(context)
        val saved = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).getString(KEY, null)
        return all.firstOrNull { it.url == saved } ?: all.first()
    }

    /** Saves the choice; false for a server this build doesn't offer. */
    fun choose(context: Context, url: String): Boolean {
        if (list(context).none { it.url == url }) return false
        context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit().putString(KEY, url).apply()
        return true
    }

    /** The server after the current one (wrapping); null when there's only one. */
    fun next(context: Context): Server? {
        val all = list(context)
        if (all.size < 2) return null
        val at = all.indexOfFirst { it.url == current(context).url }
        return all[(at + 1) % all.size]
    }

    /** Chooses the server after the current one (wrapping); false when there's only one. */
    fun chooseNext(context: Context): Boolean = next(context)?.let { choose(context, it.url) } ?: false

    private const val SWITCH_SHORTCUT = "switch_server"

    /**
     * The app icon's long-press "Switch to <name>" entry, naming the server it
     * opens (the long label adds its host). Null when this build offers one server.
     */
    fun switchShortcut(context: Context): ShortcutInfoCompat? {
        val to = next(context) ?: return null
        return ShortcutInfoCompat.Builder(context, SWITCH_SHORTCUT)
            .setShortLabel("Switch to ${to.name}")
            .setLongLabel("Switch to ${to.name} (${Uri.parse(to.url).host})")
            .setRank(0)
            .setIcon(IconCompat.createWithResource(context, R.mipmap.ic_launcher))
            .setIntent(Intent(context, MainActivity::class.java).setAction(MainActivity.ACTION_SWITCH_SERVER))
            .build()
    }

    /** Relabels the switch shortcut for the current server (or removes it when there's nothing to switch to). */
    fun refreshSwitchShortcut(context: Context) {
        val s = switchShortcut(context)
        if (s != null) ShortcutManagerCompat.pushDynamicShortcut(context, s)
        else ShortcutManagerCompat.removeDynamicShortcuts(context, listOf(SWITCH_SHORTCUT))
    }

    /** The app's Capacitor config pointed at the chosen server, optionally opening at [startPath]. */
    fun config(context: Context, name: String, startPath: String? = null): CapConfig {
        val json = baseConfig(context)
        val server = json.optJSONObject("server") ?: JSONObject().also { json.put("server", it) }
        val url = current(context).url
        if (url.isEmpty()) {
            // General app before setup: the bundled setup page, no remote origin.
            server.remove("url")
            server.put("allowNavigation", JSONArray())
        } else {
            server.put("url", url)
            server.put("allowNavigation", JSONArray().put(Uri.parse(url).host))
        }
        if (startPath != null) server.put("appStartPath", startPath)
        // loadFromFile takes a directory holding capacitor.config.json.
        val dir = File(context.cacheDir, "config-$name").apply { mkdirs() }
        File(dir, "capacitor.config.json").writeText(json.toString())
        return CapConfig.loadFromFile(context, dir.absolutePath)
    }
}
