package com.bawthub.app

import android.app.Activity
import android.app.KeyguardManager
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.media.AudioAttributes
import android.media.AudioManager
import android.media.RingtoneManager
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.os.PowerManager
import android.os.SystemClock
import android.util.Log
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.core.app.Person
import androidx.core.app.ServiceCompat
import androidx.core.content.ContextCompat
import androidx.core.graphics.drawable.IconCompat
import java.util.UUID
import java.util.concurrent.atomic.AtomicReference

/**
 * TASK-4242: a bot rings the phone. Android's own incoming-call notification
 * shows the bot's name and picture with Answer and Decline, over other apps and
 * on the lock screen, with the phone's ringtone, vibration and Do Not Disturb
 * rules. Answer opens the app in a voice call with the bot; on a locked phone
 * Android asks to unlock first, as the app is private. Declined, unanswered, too
 * late or while on another call, it leaves a missed call that opens the chat.
 */
class RingService : Service() {
    /** Who rings; [until] (epoch ms) is when to give up. [portrait] is a server path. */
    class Ring(val server: String, val bot: String, val name: String, val portrait: String?, val until: Long) {
        /** Its buttons carry this, so a late tap on an ended ring can't act on the next one. */
        val id: Uri = Uri.parse("ring:${UUID.randomUUID()}")
    }

    companion object {
        private const val TAG = "BawtHubRing"
        private const val CHANNEL = "ringing"
        private const val NOTIFICATION_ID = 4242
        private const val ACTION_ANSWER = "com.bawthub.app.ANSWER"
        private const val ACTION_DECLINE = "com.bawthub.app.DECLINE"
        /** The picture has to be there from the first ring: updating the notification stops its sound. */
        private const val PICTURE_MS = 2_500L
        /** Never longer than this, whatever the phone's clock says. */
        const val MAX_RING_MS = 45_000L

        /** One ring at a time; held in the app, never in an intent. */
        private val ringing = AtomicReference<Ring?>()
        @Volatile private var picture: IconCompat? = null

        /** How long a ring that arrives at [now] still has; 0 when it is too late. */
        fun ringFor(until: Long, now: Long): Long = (until - now).coerceIn(0, MAX_RING_MS)

        /** Blocking: call from a background thread. */
        fun ring(context: Context, ring: Ring) {
            // Delivered twice.
            if (ringing.get()?.let { it.server == ring.server && it.bot == ring.bot } == true) return
            if (tooLate(context, ring) || !canRing(context) || !ringing.compareAndSet(null, ring)) {
                return missed(context, ring, silent = false)
            }
            picture = ring.portrait?.let { MessageNotification.portrait(context, ring.server, it, PICTURE_MS) }
            try {
                ContextCompat.startForegroundService(context, Intent(context, RingService::class.java))
            } catch (e: IllegalStateException) {
                // Android lets an urgent push start this from the background; it can still say no.
                Log.w(TAG, "could not ring: $e")
                ringing.set(null)
                missed(context, ring, silent = false)
            }
        }

        /** Ends ring [id] as answered; null when it had stopped already. */
        private fun answer(context: Context, id: Uri?): Ring? = ringing.get()?.takeIf { it.id == id }?.also {
            // Stopped before the slot is free, or it would stop the next ring.
            context.stopService(Intent(context, RingService::class.java))
            ringing.set(null)
        }

        /** Its time is up, or a call is on. */
        private fun tooLate(context: Context, ring: Ring): Boolean =
            ringFor(ring.until, System.currentTimeMillis()) == 0L || onCall(context)

        /** Any call on this phone: BawtHub's own, a phone call or another app's. */
        private fun onCall(context: Context): Boolean =
            CallController.isActive ||
                context.getSystemService(AudioManager::class.java).mode != AudioManager.MODE_NORMAL

        private fun canRing(context: Context): Boolean {
            ensureChannel(context)
            return NotificationManagerCompat.from(context).areNotificationsEnabled() &&
                context.getSystemService(NotificationManager::class.java)
                    .getNotificationChannel(CHANNEL)?.importance != NotificationManager.IMPORTANCE_NONE
        }

        private fun missed(context: Context, ring: Ring, silent: Boolean) = MessageNotification.show(
            context, ring.server,
            MessageNotification.Message(ring.name, "Missed call", "/chat/${ring.bot}", "missed-call:${ring.bot}", null, null),
            silent,
        )

        private fun ensureChannel(context: Context) {
            val manager = context.getSystemService(NotificationManager::class.java)
            if (manager.getNotificationChannel(CHANNEL) != null) return
            manager.createNotificationChannel(
                NotificationChannel(CHANNEL, "Calls from your bots", NotificationManager.IMPORTANCE_HIGH).apply {
                    setSound(
                        RingtoneManager.getDefaultUri(RingtoneManager.TYPE_RINGTONE),
                        AudioAttributes.Builder()
                            .setUsage(AudioAttributes.USAGE_NOTIFICATION_RINGTONE)
                            .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
                            .build(),
                    )
                    enableVibration(true)
                    vibrationPattern = longArrayOf(0, 1_000, 1_000)
                    lockscreenVisibility = Notification.VISIBILITY_PUBLIC
                },
            )
        }

        private fun build(context: Context, ring: Ring, quiet: Boolean): Notification {
            val nothing = Intent(context, RingAnswerActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            val answer = PendingIntent.getActivity(
                context, 0, Intent(nothing).setAction(ACTION_ANSWER).setData(ring.id), PendingIntent.FLAG_IMMUTABLE,
            )
            val decline = PendingIntent.getService(
                context, 3,
                Intent(context, RingService::class.java).setAction(ACTION_DECLINE).setData(ring.id),
                PendingIntent.FLAG_IMMUTABLE,
            )
            val caller = Person.Builder().setName(ring.name).setImportant(true)
                .setIcon(picture ?: IconCompat.createWithResource(context, R.mipmap.ic_launcher))
                .build()
            return NotificationCompat.Builder(context, CHANNEL)
                .setSmallIcon(R.drawable.ic_call_notification)
                .setContentText("Incoming voice call")
                .setStyle(NotificationCompat.CallStyle.forIncomingCall(caller, decline, answer))
                .setCategory(NotificationCompat.CATEGORY_CALL)
                .setPriority(NotificationCompat.PRIORITY_MAX)
                .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
                .setOngoing(true)
                .setGroup(CHANNEL) // else Android folds it, and its buttons, in with the app's messages
                .setForegroundServiceBehavior(NotificationCompat.FOREGROUND_SERVICE_IMMEDIATE)
                .setSilent(quiet)
                .apply {
                    if (quiet) return@apply
                    val inUse = context.getSystemService(PowerManager::class.java).isInteractive &&
                        !context.getSystemService(KeyguardManager::class.java).isKeyguardLocked
                    if (inUse) {
                        // Over other apps, Android hides a call's banner after a few seconds unless it
                        // has a full-screen intent. This one does nothing if Android ever opens it.
                        setFullScreenIntent(PendingIntent.getActivity(context, 1, nothing, PendingIntent.FLAG_IMMUTABLE), true)
                    } else {
                        // The lock screen keeps the call but folds its buttons under the arrow, so
                        // tapping the call answers too. A full-screen intent would open in its place.
                        setContentIntent(answer)
                    }
                }
                .build()
                // The ringtone and vibration repeat until it is answered or gone.
                .apply { if (!quiet) flags = flags or Notification.FLAG_INSISTENT }
        }
    }

    private val main = Handler(Looper.getMainLooper())
    private var screen: PowerManager.WakeLock? = null
    private var stopAt = 0L

    private val watch = object : Runnable {
        override fun run() {
            // Out of time, or a call began meanwhile.
            if (SystemClock.elapsedRealtime() >= stopAt || onCall(this@RingService)) return giveUp()
            main.postDelayed(this, 500)
        }
    }

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        val ring = ringing.get()
        if (ring == null) {
            stopSelf(startId)
            return START_NOT_STICKY
        }
        if (intent?.action == ACTION_DECLINE) {
            if (intent.data == ring.id) giveUp()
            return START_NOT_STICKY
        }
        // A call may have begun while the picture loaded. Android still wants the
        // notification of a service it started, so that one is silent and goes at once.
        val quiet = tooLate(this, ring)
        val type = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) ServiceInfo.FOREGROUND_SERVICE_TYPE_PHONE_CALL else 0
        try {
            ServiceCompat.startForeground(this, NOTIFICATION_ID, build(this, ring, quiet), type)
        } catch (e: RuntimeException) {
            Log.w(TAG, "could not ring: $e")
            giveUp()
            return START_NOT_STICKY
        }
        if (quiet) {
            giveUp(rang = false)
            return START_NOT_STICKY
        }
        stopAt = SystemClock.elapsedRealtime() + ringFor(ring.until, System.currentTimeMillis())
        wakeScreen()
        main.removeCallbacks(watch)
        main.post(watch)
        return START_NOT_STICKY
    }

    /** Lights the screen for the call, as a phone call does; not under Do Not Disturb. */
    @Suppress("DEPRECATION") // The replacements need a screen of our own.
    private fun wakeScreen() {
        val quiet = getSystemService(NotificationManager::class.java).currentInterruptionFilter !=
            NotificationManager.INTERRUPTION_FILTER_ALL
        val level = if (quiet) PowerManager.PARTIAL_WAKE_LOCK
        else PowerManager.SCREEN_BRIGHT_WAKE_LOCK or PowerManager.ACQUIRE_CAUSES_WAKEUP
        screen = getSystemService(PowerManager::class.java).newWakeLock(level, "bawthub:ring")
            .apply { acquire(MAX_RING_MS + 5_000L) }
    }

    /** Declined, unanswered, or never [rang]. */
    private fun giveUp(rang: Boolean = true) {
        // Stopped before the slot is free, or it would stop the next ring.
        stopSelf()
        ringing.getAndSet(null)?.let { missed(applicationContext, it, silent = rang) }
    }

    override fun onDestroy() {
        main.removeCallbacks(watch)
        screen?.let { if (it.isHeld) it.release() }
        screen = null
        super.onDestroy()
    }

    /** The Answer button. Not exported, and shows nothing itself. */
    class RingAnswerActivity : Activity() {
        override fun onCreate(savedInstanceState: Bundle?) {
            super.onCreate(savedInstanceState)
            if (intent.action == ACTION_ANSWER) answer(this, intent.data)?.let { MainActivity.answerRing(this, it.server, it.bot) }
            finish()
        }
    }
}
