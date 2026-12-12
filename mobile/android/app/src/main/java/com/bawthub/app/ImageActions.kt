package com.bawthub.app

import android.app.Activity
import android.app.AlertDialog
import android.content.ClipData
import android.content.ClipboardManager
import android.content.ContentValues
import android.content.Context
import android.content.Intent
import android.os.Build
import android.os.Environment
import android.provider.MediaStore
import android.util.Base64
import android.util.Log
import android.webkit.CookieManager
import android.webkit.MimeTypeMap
import android.webkit.WebView
import android.widget.Toast
import androidx.core.content.FileProvider
import java.io.File
import java.net.HttpURLConnection
import java.net.URL
import kotlin.concurrent.thread

/**
 * Long-press on an image in the web app: Copy image, Save to Pictures, Share.
 * WebView has no image context menu of its own, so the long click is read
 * with a hit test and the image is fetched natively (with the page's cookies,
 * so signed-in uploads load).
 */
object ImageActions {
    private const val TAG = "BawtHubImage"
    private const val MAX_BYTES = 25L * 1024 * 1024

    private data class Image(val file: File, val type: String, val name: String)

    fun attach(activity: Activity, web: WebView) {
        web.setOnLongClickListener {
            val hit = web.hitTestResult
            val src = hit.extra
            val isImage = hit.type == WebView.HitTestResult.IMAGE_TYPE ||
                hit.type == WebView.HitTestResult.SRC_IMAGE_ANCHOR_TYPE
            if (!isImage || src.isNullOrBlank()) return@setOnLongClickListener false
            web.performHapticFeedback(android.view.HapticFeedbackConstants.LONG_PRESS)
            showMenu(activity, src)
            true
        }
    }

    private fun showMenu(activity: Activity, src: String) {
        val actions = arrayOf("Copy image", "Save image", "Share image")
        AlertDialog.Builder(activity)
            .setItems(actions) { _, which ->
                thread(name = "bawthub-image") {
                    val image = try { fetch(activity, src) } catch (e: Exception) {
                        Log.w(TAG, "could not load image", e)
                        null
                    }
                    activity.runOnUiThread {
                        if (image == null) toast(activity, "Couldn't load that image")
                        else when (which) {
                            0 -> copy(activity, image)
                            1 -> save(activity, image)
                            else -> share(activity, image)
                        }
                    }
                }
            }
            .show()
    }

    private fun fetch(context: Context, src: String): Image {
        val dir = File(context.cacheDir, "images").apply { mkdirs() }
        dir.listFiles()?.forEach { it.delete() }
        if (src.startsWith("data:")) {
            val comma = src.indexOf(',')
            val meta = src.substring(5, comma)
            val type = meta.substringBefore(';').ifEmpty { "image/png" }
            val bytes = if (meta.endsWith(";base64")) Base64.decode(src.substring(comma + 1), Base64.DEFAULT)
            else java.net.URLDecoder.decode(src.substring(comma + 1), "UTF-8").toByteArray()
            return write(dir, bytes.inputStream(), type, "image")
        }
        val conn = URL(src).openConnection() as HttpURLConnection
        CookieManager.getInstance().getCookie(src)?.let { conn.setRequestProperty("Cookie", it) }
        conn.connectTimeout = 15000
        conn.readTimeout = 30000
        try {
            if (conn.responseCode !in 200..299) error("HTTP ${conn.responseCode}")
            val type = conn.contentType?.substringBefore(';')?.trim()?.takeIf { it.startsWith("image/") }
                ?: "image/png"
            val base = URL(src).path.substringAfterLast('/').substringBeforeLast('.').ifEmpty { "image" }
            return conn.inputStream.use { write(dir, it, type, base) }
        } finally {
            conn.disconnect()
        }
    }

    private fun write(dir: File, input: java.io.InputStream, type: String, base: String): Image {
        val ext = MimeTypeMap.getSingleton().getExtensionFromMimeType(type) ?: "png"
        val name = "${base.take(60).replace(Regex("[^A-Za-z0-9._-]"), "_")}.$ext"
        val file = File(dir, name)
        file.outputStream().use { out ->
            val buf = ByteArray(64 * 1024)
            var total = 0L
            while (true) {
                val n = input.read(buf)
                if (n < 0) break
                total += n
                if (total > MAX_BYTES) error("image too large")
                out.write(buf, 0, n)
            }
        }
        return Image(file, type, name)
    }

    private fun uri(context: Context, image: Image) =
        FileProvider.getUriForFile(context, "${context.packageName}.fileprovider", image.file)

    private fun copy(context: Context, image: Image) {
        val clip = ClipData.newUri(context.contentResolver, image.name, uri(context, image))
        (context.getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager).setPrimaryClip(clip)
        // Android 13+ shows its own copied-to-clipboard preview.
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU) toast(context, "Image copied")
    }

    private fun share(activity: Activity, image: Image) {
        val send = Intent(Intent.ACTION_SEND)
            .setType(image.type)
            .putExtra(Intent.EXTRA_STREAM, uri(activity, image))
            .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
        send.clipData = ClipData.newRawUri(image.name, uri(activity, image))
        activity.startActivity(Intent.createChooser(send, null))
    }

    private fun save(context: Context, image: Image) {
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                val values = ContentValues().apply {
                    put(MediaStore.Images.Media.DISPLAY_NAME, image.name)
                    put(MediaStore.Images.Media.MIME_TYPE, image.type)
                    put(MediaStore.Images.Media.RELATIVE_PATH, "${Environment.DIRECTORY_PICTURES}/BawtHub")
                }
                val resolver = context.contentResolver
                val dest = resolver.insert(MediaStore.Images.Media.EXTERNAL_CONTENT_URI, values)
                    ?: error("no MediaStore entry")
                resolver.openOutputStream(dest)?.use { out -> image.file.inputStream().use { it.copyTo(out) } }
            } else {
                @Suppress("DEPRECATION")
                val dir = File(Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_PICTURES), "BawtHub")
                dir.mkdirs()
                image.file.copyTo(File(dir, image.name), overwrite = true)
            }
            toast(context, "Saved to Pictures/BawtHub")
        } catch (e: Exception) {
            Log.w(TAG, "could not save image", e)
            toast(context, "Couldn't save that image")
        }
    }

    private fun toast(context: Context, text: String) =
        Toast.makeText(context, text, Toast.LENGTH_SHORT).show()
}
