package com.bawthub.app

import android.Manifest
import android.app.Activity
import android.app.DownloadManager
import android.content.ContentValues
import android.content.Context
import android.content.pm.PackageManager
import android.os.Build
import android.os.Environment
import android.provider.MediaStore
import android.util.Log
import androidx.core.app.ActivityCompat
import androidx.core.content.ContextCompat
import java.io.File
import java.io.InputStream

/**
 * TASK-4262: a download tapped in the page. WebView ignores downloads, so the
 * page hands them over (nativeShell/downloads.ts): a file on the server by its
 * address, a file the page made itself as bytes. Both land in the phone's
 * Downloads, and Android's own notice opens them. The app fetches server files
 * itself (PageFetch): Android's download manager would send the page's sign-in
 * along to any site a redirect names.
 */
object Downloads {
    private const val TAG = "BawtHubDownload"
    private const val FALLBACK = "download"

    /** Storage allows 255 bytes for a name; this leaves room for a number when it is taken. */
    private const val MAX_NAME_BYTES = 200

    /** Android 8–9 ask for storage first; later versions need no permission. */
    fun allowed(activity: Activity): Boolean {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) return true
        val storage = Manifest.permission.WRITE_EXTERNAL_STORAGE
        if (ContextCompat.checkSelfPermission(activity, storage) == PackageManager.PERMISSION_GRANTED) return true
        ActivityCompat.requestPermissions(activity, arrayOf(storage), 4262)
        return false
    }

    /** Saves a file of [server]. Blocking. False when it is saved but Android wouldn't show its notice. */
    fun fetch(context: Context, url: String, server: String, name: String, type: String?): Boolean {
        val conn = PageFetch.open(url) { sameServer(it, server) }
        try {
            return conn.inputStream.use { save(context, it, name, type) }
        } finally {
            conn.disconnect()
        }
    }

    /** Saves [input]. Blocking. False when it is saved but Android wouldn't show its notice. */
    fun save(context: Context, input: InputStream, name: String, type: String?): Boolean {
        val file = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) insert(context, input, name, type)
        else {
            @Suppress("DEPRECATION")
            val dir = Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_DOWNLOADS).apply { mkdirs() }
            reserve(dir, name).also { file ->
                try {
                    file.outputStream().use { input.copyTo(it) }
                } catch (e: Exception) {
                    file.delete()
                    throw e
                }
            }
        }
        return try {
            val manager = context.getSystemService(Context.DOWNLOAD_SERVICE) as DownloadManager
            @Suppress("DEPRECATION")
            manager.addCompletedDownload(
                file.name, file.name, true, type ?: "application/octet-stream", file.path, file.length(), true,
            )
            true
        } catch (e: Exception) {
            Log.w(TAG, "saved, but no notice", e)
            false
        }
    }

    @androidx.annotation.RequiresApi(Build.VERSION_CODES.Q)
    private fun insert(context: Context, input: InputStream, name: String, type: String?): File {
        val resolver = context.contentResolver
        val values = ContentValues().apply {
            put(MediaStore.Downloads.DISPLAY_NAME, name)
            if (type != null) put(MediaStore.Downloads.MIME_TYPE, type)
            put(MediaStore.Downloads.IS_PENDING, 1) // hidden from other apps until it is whole
        }
        val dest = resolver.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values) ?: error("no MediaStore entry")
        try {
            (resolver.openOutputStream(dest) ?: error("no output")).use { input.copyTo(it) }
            resolver.update(dest, ContentValues().apply { put(MediaStore.Downloads.IS_PENDING, 0) }, null, null)
            @Suppress("DEPRECATION")
            return resolver.query(dest, arrayOf(MediaStore.Downloads.DATA), null, null, null)
                ?.use { if (it.moveToFirst()) File(it.getString(0)) else null } ?: error("no saved file")
        } catch (e: Exception) {
            resolver.delete(dest, null, null)
            throw e
        }
    }

    /** A new empty file [name] in [dir], numbered when it is taken. Created at once, so two downloads never share one. */
    internal fun reserve(dir: File, name: String): File {
        val base = name.substringBeforeLast('.')
        val ext = name.substringAfterLast('.', "").let { if (it.isEmpty()) "" else ".$it" }
        return generateSequence(0) { it + 1 }
            .map { File(dir, if (it == 0) name else "$base ($it)$ext") }
            .first { it.createNewFile() }
    }

    /** A plain file name: no folders, no characters storage refuses, not hidden, not too long. */
    internal fun safeName(raw: String?): String {
        val clean = raw.orEmpty()
            .replace(Regex("[\\\\/:*?\"<>|\\p{Cntrl}]"), "_")
            .trim().trimStart('.').trimEnd('.', ' ')
        if (clean.isEmpty()) return FALLBACK
        val ext = clean.substringAfterLast('.', "").takeIf { it.length in 1..10 && it.length < clean.length - 1 }
            ?.let { ".$it" }.orEmpty()
        return cut(clean.removeSuffix(ext), MAX_NAME_BYTES - ext.toByteArray().size) + ext
    }

    /** The start of [text] that fits in [bytes], never splitting a character. */
    private fun cut(text: String, bytes: Int): String {
        var used = 0
        var end = 0
        while (end < text.length) {
            val char = text.codePointAt(end)
            used += String(Character.toChars(char)).toByteArray().size
            if (used > bytes) break
            end += Character.charCount(char)
        }
        return text.substring(0, end)
    }

    /** The page may only fetch from the server it came from. */
    internal fun sameServer(url: String, server: String): Boolean {
        val a = origin(url) ?: return false
        return a == origin(server)
    }

    private fun origin(url: String): String? = try {
        val u = java.net.URI(url)
        val scheme = u.scheme?.lowercase()
        if ((scheme != "https" && scheme != "http") || u.host == null) null
        else "$scheme://${u.host.lowercase()}:${if (u.port != -1) u.port else if (scheme == "https") 443 else 80}"
    } catch (_: java.net.URISyntaxException) {
        null
    }
}
