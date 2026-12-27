package com.bawthub.app

import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.provider.OpenableColumns
import android.util.Log
import androidx.core.content.pm.ShortcutInfoCompat
import androidx.core.content.pm.ShortcutManagerCompat
import androidx.core.graphics.drawable.IconCompat
import java.io.File
import kotlin.concurrent.thread

/**
 * Things shared into BawtHub from other apps, and the per-bot share targets.
 *
 * Android's share sheet lists BawtHub, plus a Direct Share entry per bot (the
 * dynamic shortcuts the web app publishes through `setShareTargets`). A share
 * is copied into app storage, then the web app takes it with
 * `takePendingShare` and opens that bot's chat with the text in the composer
 * and the files attached. Tapping a bot's launcher shortcut opens its chat.
 */
object Share {
    private const val TAG = "BawtHubShare"
    const val CATEGORY = "com.bawthub.app.category.BOT_SHARE"
    const val ACTION_OPEN_BOT = "com.bawthub.app.OPEN_BOT"
    const val EXTRA_BOT = "com.bawthub.app.BOT"
    private const val SHORTCUT_PREFIX = "bot:"

    /** Larger shares are cut off here; the web app gets them through the bridge as base64. */
    private const val MAX_BYTES = 15L * 1024 * 1024

    data class SharedFile(val file: File, val name: String, val type: String)
    data class Pending(val bot: String?, val text: String?, val files: List<SharedFile>)

    @Volatile var pending: Pending? = null

    fun shortcutId(bot: String) = SHORTCUT_PREFIX + bot

    /** Handles a share or a bot shortcut; false when [intent] is neither. */
    fun receive(context: Context, intent: Intent?): Boolean {
        intent ?: return false
        when (intent.action) {
            ACTION_OPEN_BOT -> {
                val bot = intent.getStringExtra(EXTRA_BOT) ?: return false
                ShortcutManagerCompat.reportShortcutUsed(context, shortcutId(bot))
                deliver(Pending(bot, null, emptyList()))
                return true
            }
            Intent.ACTION_SEND, Intent.ACTION_SEND_MULTIPLE -> {}
            else -> return false
        }
        val bot = intent.getStringExtra(Intent.EXTRA_SHORTCUT_ID)
            ?.takeIf { it.startsWith(SHORTCUT_PREFIX) }?.removePrefix(SHORTCUT_PREFIX)
        bot?.let { ShortcutManagerCompat.reportShortcutUsed(context, shortcutId(it)) }
        val text = intent.getCharSequenceExtra(Intent.EXTRA_TEXT)?.toString()?.trim()
        val subject = intent.getStringExtra(Intent.EXTRA_SUBJECT)?.trim()
        val body = listOfNotNull(subject?.takeIf { it.isNotEmpty() && text?.contains(it) != true }, text?.takeIf { it.isNotEmpty() })
            .joinToString("\n").ifEmpty { null }
        val uris = streams(intent)
        // Copying can take a moment (photos from cloud storage); keep it off the UI thread.
        thread(name = "bawthub-share") {
            deliver(Pending(bot, body, copy(context, uris, intent.type)))
        }
        return true
    }

    private fun deliver(p: Pending) {
        pending = p
        ShellPlugin.deliverAction("share")
    }

    @Suppress("DEPRECATION")
    private fun streams(intent: Intent): List<Uri> = when (intent.action) {
        Intent.ACTION_SEND -> listOfNotNull(
            if (Build.VERSION.SDK_INT >= 33) intent.getParcelableExtra(Intent.EXTRA_STREAM, Uri::class.java)
            else intent.getParcelableExtra(Intent.EXTRA_STREAM),
        )
        else -> (
            if (Build.VERSION.SDK_INT >= 33) intent.getParcelableArrayListExtra(Intent.EXTRA_STREAM, Uri::class.java)
            else intent.getParcelableArrayListExtra(Intent.EXTRA_STREAM)
            ).orEmpty()
    }

    private fun copy(context: Context, uris: List<Uri>, sharedType: String?): List<SharedFile> {
        val dir = File(context.cacheDir, "share").apply {
            deleteRecursively()
            mkdirs()
        }
        var total = 0L
        val out = mutableListOf<SharedFile>()
        uris.forEachIndexed { i, uri ->
            try {
                val resolver = context.contentResolver
                val name = resolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null)?.use { c ->
                    if (c.moveToFirst()) c.getString(0) else null
                } ?: uri.lastPathSegment ?: "shared-${i + 1}"
                val type = resolver.getType(uri)
                    ?: sharedType?.takeUnless { it.contains('*') }
                    ?: "application/octet-stream"
                val file = File(dir, "$i")
                val size = resolver.openInputStream(uri)?.use { input ->
                    file.outputStream().use { input.copyTo(it) }
                } ?: return@forEachIndexed
                if (total + size > MAX_BYTES) {
                    file.delete()
                    return@forEachIndexed
                }
                total += size
                out += SharedFile(file, name, type)
            } catch (e: Exception) {
                Log.w(TAG, "could not read a shared item", e)
            }
        }
        return out
    }

    /** Replaces the per-bot share targets with [bots] (slug to name), most used first. */
    fun publish(context: Context, bots: List<Pair<String, String>>) {
        // The app icon's "Switch to …" shortcut is dynamic too; keep it, first.
        val switch = Servers.switchShortcut(context)
        val max = ShortcutManagerCompat.getMaxShortcutCountPerActivity(context).coerceAtMost(8) -
            (if (switch != null) 1 else 0)
        val icon = IconCompat.createWithResource(context, R.mipmap.ic_launcher)
        val shortcuts = listOfNotNull(switch) + bots.take(max).mapIndexed { rank, (slug, name) ->
            shortcut(context, slug, name, icon).setRank(rank + 1).build()
        }
        ShortcutManagerCompat.setDynamicShortcuts(context, shortcuts)
    }

    /** Adds or updates one bot's share target: a notification from it needs one to show as a conversation. */
    fun publishOne(context: Context, slug: String, name: String, icon: IconCompat) {
        ShortcutManagerCompat.pushDynamicShortcut(context, shortcut(context, slug, name, icon).setRank(1).build())
    }

    private fun shortcut(context: Context, slug: String, name: String, icon: IconCompat) =
        ShortcutInfoCompat.Builder(context, shortcutId(slug))
            .setShortLabel(name)
            .setLongLived(true)
            .setIcon(icon)
            .setCategories(setOf(CATEGORY))
            .setIntent(
                Intent(context, MainActivity::class.java)
                    .setAction(ACTION_OPEN_BOT)
                    .putExtra(EXTRA_BOT, slug),
            )
}
