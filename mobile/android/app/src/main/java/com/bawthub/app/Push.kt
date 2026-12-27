package com.bawthub.app

import android.Manifest
import android.app.NotificationManager
import android.content.Context
import android.content.pm.PackageManager
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.os.PowerManager
import android.util.Log
import androidx.core.app.NotificationManagerCompat
import androidx.core.content.ContextCompat
import org.json.JSONObject
import org.unifiedpush.android.connector.FailedReason
import org.unifiedpush.android.connector.PushService
import org.unifiedpush.android.connector.UnifiedPush
import org.unifiedpush.android.connector.data.PushEndpoint
import org.unifiedpush.android.connector.data.PushMessage
import java.util.concurrent.ConcurrentHashMap
import kotlin.concurrent.thread

/**
 * TASK-4260: notifications in the app. Each server registers this phone as an
 * ordinary web push device under its own key: Google carries the message
 * encrypted and only this phone can read it, so the app needs no Google project.
 * The registration is named by its server's address, which says where a
 * message came from.
 */
object Push {
    private const val TAG = "BawtHubPush"
    private const val PREFS = "bawthub.push"
    private const val TIMEOUT_MS = 20_000L

    /** This phone's address for one server, and the keys the server encrypts with. */
    data class Device(val endpoint: String, val p256dh: String, val auth: String)

    private val waiting = ConcurrentHashMap<String, (Device?) -> Unit>()
    private val renewed = ConcurrentHashMap.newKeySet<String>()

    private fun prefs(context: Context) = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)

    fun device(context: Context, server: String): Device? = try {
        prefs(context).getString(server, null)?.let(::JSONObject)?.let {
            Device(it.getString("endpoint"), it.getString("p256dh"), it.getString("auth"))
        }
    } catch (_: Exception) {
        null
    }

    /** Whether Android shows this app's messages; null when it can still ask. */
    fun allowed(context: Context): Boolean? {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU &&
            ContextCompat.checkSelfPermission(context, Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED
        ) return null
        val manager = context.getSystemService(NotificationManager::class.java)
        return NotificationManagerCompat.from(context).areNotificationsEnabled() &&
            manager.getNotificationChannel(MessageNotification.CHANNEL)?.importance != NotificationManager.IMPORTANCE_NONE
    }

    /** Registers this phone for [server]; [done] gets null when Google didn't answer or refused. */
    fun enable(context: Context, server: String, vapid: String, done: (Device?) -> Unit) {
        val app = context.applicationContext
        waiting.put(server, done)?.invoke(null)
        try {
            // A reinstalled server has a new key. Google hands out a dead address when a
            // registration changes keys, so the old one ends first.
            val before = prefs(app).getString(vapidKey(server), null)
            if (before != null && before != vapid) disable(app, server)
            prefs(app).edit().putString(vapidKey(server), vapid).apply()
            register(app, server, vapid)
        } catch (e: Exception) {
            Log.w(TAG, "could not register", e)
            finish(server, null)
            return
        }
        Handler(Looper.getMainLooper()).postDelayed({ if (waiting.remove(server, done)) done(null) }, TIMEOUT_MS)
    }

    /** Google can change a phone's address: asks once per app start, and tells the page if it did. */
    fun renew(context: Context, server: String) {
        val vapid = prefs(context).getString(vapidKey(server), null) ?: return
        if (!renewed.add(server)) return
        try {
            register(context.applicationContext, server, vapid)
        } catch (e: Exception) {
            Log.w(TAG, "could not renew", e)
        }
    }

    fun disable(context: Context, server: String) {
        prefs(context).edit().remove(server).remove(vapidKey(server)).apply()
        UnifiedPush.unregister(context.applicationContext, server)
    }

    private fun register(app: Context, server: String, vapid: String) {
        // Always the built-in Google delivery, never another push app on the phone.
        UnifiedPush.saveDistributor(app, app.packageName)
        UnifiedPush.register(app, server, null, vapid)
    }

    private fun vapidKey(server: String) = "vapid:$server"

    internal fun registered(context: Context, server: String, device: Device?) {
        // Turned off while Google was answering: stays off.
        if (device != null && prefs(context).contains(vapidKey(server))) {
            val changed = device(context, server)?.endpoint != device.endpoint
            prefs(context).edit().putString(
                server,
                JSONObject().put("endpoint", device.endpoint).put("p256dh", device.p256dh).put("auth", device.auth).toString(),
            ).apply()
            if (changed) ShellPlugin.instance?.emitPushChanged()
        }
        finish(server, device)
    }

    internal fun dropped(context: Context, server: String) {
        prefs(context).edit().remove(server).apply()
    }

    private fun finish(server: String, device: Device?) {
        waiting.remove(server)?.invoke(device)
    }
}

/** Where the push library hands over registrations and decrypted messages. */
class MessagePushService : PushService() {
    override fun onNewEndpoint(endpoint: PushEndpoint, instance: String) {
        val keys = endpoint.pubKeySet
        Push.registered(this, instance, keys?.let { Push.Device(endpoint.url, it.pubKey, it.auth) })
    }

    override fun onRegistrationFailed(reason: FailedReason, instance: String) {
        Log.w("BawtHubPush", "registration failed: $reason")
        Push.registered(this, instance, null)
    }

    override fun onUnregistered(instance: String) = Push.dropped(this, instance)

    override fun onMessage(message: PushMessage, instance: String) {
        // One this phone couldn't decrypt isn't from the server.
        if (!message.decrypted) return
        val app = applicationContext
        val awake = app.getSystemService(PowerManager::class.java)
            .newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "bawthub:message")
            .apply { acquire(MessageNotification.PICTURE_MS + 5_000L) }
        thread(name = "bawthub-message") {
            try {
                val raw = String(message.content)
                val m = MessageNotification.parse(raw)
                val bot = MessageNotification.botIn(m.url)
                if (m.ringUntil != null && bot != null) {
                    RingService.ring(app, RingService.Ring(instance, bot, m.title, m.icon, m.ringUntil))
                } else {
                    MessageNotification.show(app, instance, m)
                }
            } catch (e: Exception) {
                Log.w("BawtHubPush", "could not show a message", e)
            } finally {
                if (awake.isHeld) awake.release()
            }
        }
    }
}
