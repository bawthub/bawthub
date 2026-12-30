package com.bawthub.app

import android.Manifest
import android.annotation.SuppressLint
import android.app.Activity
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.BitmapShader
import android.graphics.Canvas
import android.graphics.Matrix
import android.graphics.Paint
import android.graphics.Shader
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.util.Log
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.core.app.Person
import androidx.core.content.ContextCompat
import androidx.core.content.FileProvider
import androidx.core.graphics.drawable.IconCompat
import org.json.JSONObject
import java.io.File
import java.net.URLDecoder
import java.security.MessageDigest
import java.util.concurrent.TimeUnit

/**
 * TASK-4260: a server's push as a phone notification. One with a picture looks
 * like a picture text: the bot as the person who sent it, its line, the photo.
 * The text shows at once; the pictures are then loaded from the server with the
 * app's own sign-in and added quietly, or left out when they can't be.
 */
object MessageNotification {
    const val CHANNEL = "messages"
    /** How long the pictures may take, all in all. */
    const val PICTURE_MS = 12_000L
    /** Long enough for Android to show a new message's banner. */
    private const val BANNER_MS = 6_000L
    private const val TAG = "BawtHubPush"
    private const val ID = 1
    /** Sharp enough for the ring screen's circle (RingActivity). */
    private const val ICON_PX = 384
    private const val PICTURE_WIDTH_DP = 260
    private const val PICTURE_HEIGHT_DP = 200
    private const val KEEP_DAYS = 7L

    /** What the server sent. Paths are on that server; anything else is dropped. */
    data class Message(
        val title: String,
        val body: String,
        val url: String,
        val tag: String,
        val image: String?,
        val icon: String?,
        /** The bot in [url] is calling (RingService), until this time (epoch ms). */
        val ringUntil: Long? = null,
    )

    private val APP_PATH = Regex("""/(?![/\\])[^\\\s]*""")

    /** [value] when it is a path on the server, never an address elsewhere. */
    fun appPath(value: String?): String? = value?.takeIf { APP_PATH.matches(it) }

    fun parse(raw: String): Message {
        val o = try { JSONObject(raw) } catch (_: Exception) { JSONObject().put("body", raw) }
        fun text(key: String) = if (o.isNull(key)) null else o.optString(key).takeIf { it.isNotBlank() }
        return Message(
            title = text("title") ?: "BawtHub",
            body = text("body").orEmpty(),
            url = appPath(text("url")) ?: "/",
            tag = text("tag") ?: digest(raw),
            image = appPath(text("image")),
            icon = appPath(text("icon")),
            ringUntil = o.optLong("ringUntil").takeIf { it > 0 },
        )
    }

    /** The bot whose chat [url] opens. */
    fun botIn(url: String): String? = Regex("^/chat/([A-Za-z0-9_~-][A-Za-z0-9._~-]*)").find(url)?.groupValues?.get(1)

    /** A bot's picture as a small circle, or null; blocking, for at most [ms]. */
    fun portrait(context: Context, server: String, path: String, ms: Long): IconCompat? =
        load(AssistClient(context, server), path, System.nanoTime() + TimeUnit.MILLISECONDS.toNanos(ms))?.let(::roundIcon)

    private fun load(client: AssistClient, path: String, deadline: Long): ByteArray? =
        try {
            client.picture(path, deadline)
        } catch (e: Exception) {
            Log.w(TAG, "a notification's picture didn't load: ${e.message}")
            null
        }

    /** Blocking when [m] has pictures: call from a background thread then. */
    fun show(context: Context, server: String, m: Message, silent: Boolean = false) {
        // The server's tag replaces an earlier notification; two servers' tags stay apart.
        val tag = "$server ${m.tag}"
        ensureChannel(context)
        post(context, tag, build(context, server, tag, m, null, null, loaded = false, silent))
        clearSeenIn(context, BANNER_MS)
        if (m.image == null && m.icon == null) return

        val deadline = System.nanoTime() + TimeUnit.MILLISECONDS.toNanos(PICTURE_MS)
        val client = AssistClient(context, server)
        val dir = File(context.cacheDir, "push").apply { mkdirs() }
        val old = System.currentTimeMillis() - TimeUnit.DAYS.toMillis(KEEP_DAYS)
        dir.listFiles()?.forEach { if (it.lastModified() < old) it.delete() }
        val picture = m.image?.let { load(client, it, deadline) }?.let { bytes ->
            val file = File(dir, digest(tag))
            if (!writeFitted(context, bytes, file)) return@let null
            Picture(FileProvider.getUriForFile(context, "${context.packageName}.fileprovider", file), "image/png")
        }
        val portrait = m.icon?.let { load(client, it, deadline) }?.let(::roundIcon)
        if (m.image == null && portrait == null) return
        // Swiped away or opened meanwhile: it doesn't come back.
        val manager = context.getSystemService(NotificationManager::class.java)
        if (manager.activeNotifications.none { it.tag == tag && it.id == ID }) return
        post(context, tag, build(context, server, tag, m, picture, portrait, loaded = true, silent))
    }

    /**
     * TASK-4708: Android's number on the app icon counts the notifications still in the
     * shade, so one that was seen has to go. The page says which bots' chats it shows.
     */
    @Volatile private var chatsShown: Set<String> = emptySet()

    fun showsChats(context: Context, bots: Set<String>) {
        chatsShown = bots
        clearSeen(context)
    }

    /** The app is on its way to [url]: until its page says so, the chats it showed before don't count as looked at. */
    fun opening(url: String) {
        if (botIn(url) !in chatsShown) chatsShown = emptySet()
    }

    /** Whether someone looking at the chats of [bots] has seen what [url] leads to. "/" is the app itself. */
    fun seenIn(url: String, bots: Set<String>): Boolean = url == "/" || botIn(url) in bots

    /** The approval [url] opens over its bot's chat. */
    fun approvalIn(url: String): String? =
        Regex("[?&]approval=([^&#]+)").find(url)?.groupValues?.get(1)?.let { URLDecoder.decode(it, "UTF-8") }

    /** An approval that was decided, here or elsewhere, asks for nothing any more. */
    fun approvalDecided(context: Context, id: String) = clear(context) { approvalIn(it) == id }

    /** [clearSeen] in a moment: the banner of a new one shows first, and an opened app reaches its page. */
    fun clearSeenIn(context: Context, ms: Long) {
        val app = context.applicationContext
        Handler(Looper.getMainLooper()).postDelayed({ clearSeen(app) }, ms)
    }

    private fun clearSeen(context: Context) {
        if (PlaybackLock.mainVisible) clear(context) { seenIn(it, chatsShown) }
    }

    /** Takes back this server's message notifications whose link [matches]; calls and rings have none. */
    private fun clear(context: Context, matches: (String) -> Boolean) {
        val server = Servers.current(context).url
        val manager = context.getSystemService(NotificationManager::class.java)
        for (shown in manager.activeNotifications) {
            val extras = shown.notification.extras
            val url = extras.getString(NotificationTapActivity.EXTRA_URL) ?: continue
            if (shown.id == ID && extras.getString(NotificationTapActivity.EXTRA_SERVER) == server && matches(url)) {
                manager.cancel(shown.tag, ID)
            }
        }
    }

    private data class Picture(val uri: Uri, val type: String)

    /** [loaded]: the second time round, with whichever pictures could be loaded. */
    private fun build(context: Context, server: String, tag: String, m: Message, picture: Picture?, portrait: IconCompat?, loaded: Boolean, silent: Boolean) =
        NotificationCompat.Builder(context, CHANNEL)
            .setSmallIcon(R.drawable.ic_message_notification)
            .setColor(ContextCompat.getColor(context, R.color.systemBars))
            .setContentTitle(m.title)
            .setContentText(m.body)
            .setCategory(NotificationCompat.CATEGORY_MESSAGE)
            .setPriority(NotificationCompat.PRIORITY_HIGH)
            .setAutoCancel(true)
            // The pictures arrive on a notification that already made its sound.
            .setOnlyAlertOnce(loaded)
            .setSilent(silent)
            .setContentIntent(tapIntent(context, server, tag, m.url))
            // What clear() goes by.
            .addExtras(Bundle().apply {
                putString(NotificationTapActivity.EXTRA_SERVER, server)
                putString(NotificationTapActivity.EXTRA_URL, m.url)
            })
            .apply {
                if (m.image == null) {
                    setStyle(NotificationCompat.BigTextStyle().bigText(m.body))
                    return@apply
                }
                val icon = portrait ?: IconCompat.createWithResource(context, R.mipmap.ic_launcher)
                val bot = botIn(m.url)
                val sender = Person.Builder().setName(m.title).setKey(bot ?: m.title).setIcon(icon).build()
                val now = System.currentTimeMillis()
                val style = NotificationCompat.MessagingStyle(Person.Builder().setName("You").build())
                // One message, not two: closed, Android shows only the last one, and that is the bot's line.
                val text = if (loaded && picture == null) "${m.body}\nPhoto. Tap to see it.".trim() else m.body
                if (text.isNotEmpty() || picture == null) style.addMessage(text, now, sender)
                if (picture != null) {
                    style.addMessage(NotificationCompat.MessagingStyle.Message("Photo", now, sender).setData(picture.type, picture.uri))
                }
                setStyle(style)
                // Android files it under Conversations, with the bot's face, when it knows the bot as
                // a shortcut. Shortcuts open the app's current server, so only for its bots.
                if (bot != null && server == Servers.current(context).url) {
                    try {
                        Share.publishOne(context, bot, m.title, icon)
                        setShortcutId(Share.shortcutId(bot))
                    } catch (e: Exception) {
                        Log.w(TAG, "no shortcut for the sender", e)
                    }
                }
            }
            .build()

    // Without the permission nothing is posted; the app's setting says so.
    @SuppressLint("MissingPermission")
    private fun post(context: Context, tag: String, n: android.app.Notification) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU &&
            ContextCompat.checkSelfPermission(context, Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED
        ) return
        NotificationManagerCompat.from(context).notify(tag, ID, n)
    }

    private fun tapIntent(context: Context, server: String, tag: String, url: String): PendingIntent =
        PendingIntent.getActivity(
            context,
            0,
            // The data only tells one notification's intent from another's.
            Intent(context, NotificationTapActivity::class.java)
                .setData(Uri.fromParts("bawthub-message", tag, null))
                .putExtra(NotificationTapActivity.EXTRA_SERVER, server)
                .putExtra(NotificationTapActivity.EXTRA_URL, url)
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK),
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
        )

    private fun ensureChannel(context: Context) {
        val manager = context.getSystemService(NotificationManager::class.java)
        if (manager.getNotificationChannel(CHANNEL) != null) return
        manager.createNotificationChannel(
            NotificationChannel(CHANNEL, "Messages from your bots", NotificationManager.IMPORTANCE_HIGH),
        )
    }

    /**
     * Saves the picture small enough to leave room for the bot's line: Android shows it at its
     * own size, and a tall one pushes the text out of the opened notification.
     */
    private fun writeFitted(context: Context, bytes: ByteArray, file: File): Boolean {
        val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
        BitmapFactory.decodeByteArray(bytes, 0, bytes.size, bounds)
        if (bounds.outWidth <= 0 || bounds.outHeight <= 0) return false
        val density = context.resources.displayMetrics.density
        val (width, height) = fit(bounds.outWidth, bounds.outHeight, (PICTURE_WIDTH_DP * density).toInt(), (PICTURE_HEIGHT_DP * density).toInt())
        var sample = 1
        while (bounds.outWidth / (sample * 2) >= width) sample *= 2
        val source = BitmapFactory.decodeByteArray(bytes, 0, bytes.size, BitmapFactory.Options().apply { inSampleSize = sample })
            ?: return false
        val fitted = Bitmap.createScaledBitmap(source, width, height, true)
        return file.outputStream().use { fitted.compress(Bitmap.CompressFormat.PNG, 100, it) }
    }

    /** The largest size within the limits that keeps the picture's shape, never larger than it is. */
    fun fit(width: Int, height: Int, maxWidth: Int, maxHeight: Int): Pair<Int, Int> {
        val scale = minOf(1.0, maxWidth.toDouble() / width, maxHeight.toDouble() / height)
        return maxOf(1, (width * scale).toInt()) to maxOf(1, (height * scale).toInt())
    }

    /** The portrait as a small circle; a tall one keeps its top, where the face is. */
    private fun roundIcon(bytes: ByteArray): IconCompat? {
        val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
        BitmapFactory.decodeByteArray(bytes, 0, bytes.size, bounds)
        val side = minOf(bounds.outWidth, bounds.outHeight)
        if (side <= 0) return null
        var sample = 1
        while (side / (sample * 2) >= ICON_PX) sample *= 2
        val source = BitmapFactory.decodeByteArray(bytes, 0, bytes.size, BitmapFactory.Options().apply { inSampleSize = sample })
            ?: return null
        val scale = ICON_PX.toFloat() / minOf(source.width, source.height)
        val out = Bitmap.createBitmap(ICON_PX, ICON_PX, Bitmap.Config.ARGB_8888)
        val paint = Paint(Paint.ANTI_ALIAS_FLAG or Paint.FILTER_BITMAP_FLAG)
        paint.shader = BitmapShader(source, Shader.TileMode.CLAMP, Shader.TileMode.CLAMP).apply {
            setLocalMatrix(Matrix().apply {
                setScale(scale, scale)
                postTranslate((ICON_PX - source.width * scale) / 2f, 0f)
            })
        }
        Canvas(out).drawCircle(ICON_PX / 2f, ICON_PX / 2f, ICON_PX / 2f, paint)
        return IconCompat.createWithBitmap(out)
    }

    private fun digest(s: String): String =
        MessageDigest.getInstance("SHA-256").digest(s.toByteArray()).joinToString("") { "%02x".format(it) }
}

/**
 * A tapped notification. Not exported, so its extras are the ones written above;
 * MainActivity is open to every app on the phone and takes no page from an intent.
 */
class NotificationTapActivity : Activity() {
    companion object {
        const val EXTRA_SERVER = "server"
        const val EXTRA_URL = "url"
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val server = intent.getStringExtra(EXTRA_SERVER)
        val url = MessageNotification.appPath(intent.getStringExtra(EXTRA_URL))
        if (server != null && url != null) MainActivity.openFromNotification(this, server, url)
        finish()
    }
}
