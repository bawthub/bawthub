package com.bawthub.app

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.Build
import android.os.IBinder
import androidx.core.app.NotificationCompat
import androidx.core.app.Person
import androidx.core.app.ServiceCompat

/**
 * Keeps the app (and its WebView, which carries the call audio) running while a
 * call is up and the screen is off or another app is in front. Shows the
 * ongoing-call notification, on the lock screen too, with the bot's name, the
 * call's state in one word, Mute/Unmute and End.
 *
 * TASK-3049: the web call engine owns mute. The Mute button only asks it
 * (`muteRequested`); the engine's answer comes back through [update], so the
 * notification, the composer and the call card always agree.
 */
class CallService : Service() {
    companion object {
        private const val CHANNEL = "calls"
        private const val NOTIFICATION_ID = 2951
        private const val EXTRA_LABEL = "label"
        private const val EXTRA_MUTED = "muted"
        const val ACTION_HANG_UP = "com.bawthub.app.HANG_UP"
        const val ACTION_MUTE = "com.bawthub.app.MUTE"

        private var label = "BawtHub"
        private var status = "Listening"
        private var muted = false
        private var running = false

        private const val EXTRA_HANDS_FREE = "handsFree"

        fun intent(context: Context, label: String, handsFree: Boolean = false): Intent =
            Intent(context, CallService::class.java).putExtra(EXTRA_LABEL, label).putExtra(EXTRA_HANDS_FREE, handsFree)

        /** The call's one-word state, mute and the bot now on it, from the web engine; redraws the notification. */
        fun update(context: Context, status: String, muted: Boolean, bot: String?) {
            this.status = status
            this.muted = muted
            bot?.let { label = it }
            if (!running) return
            context.getSystemService(NotificationManager::class.java).notify(NOTIFICATION_ID, build(context))
        }

        private fun build(context: Context): Notification {
            val open = PendingIntent.getActivity(
                context, 0,
                Intent(context, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP),
                PendingIntent.FLAG_IMMUTABLE,
            )
            val hangUp = PendingIntent.getService(
                context, 1,
                Intent(context, CallService::class.java).setAction(ACTION_HANG_UP),
                PendingIntent.FLAG_IMMUTABLE,
            )
            // The extra names the state the button asks for, so a stale tap can't flip it back.
            val mute = PendingIntent.getService(
                context, 2,
                Intent(context, CallService::class.java).setAction(ACTION_MUTE).putExtra(EXTRA_MUTED, !muted),
                PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
            )
            return NotificationCompat.Builder(context, CHANNEL)
                .setSmallIcon(R.drawable.ic_call_notification)
                .setContentIntent(open)
                .setOngoing(true)
                .setGroup(CHANNEL) // else Android folds it, and its buttons, in with the app's messages
                .setOnlyAlertOnce(true)
                .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
                .setContentText(status)
                .setStyle(NotificationCompat.CallStyle.forOngoingCall(Person.Builder().setName(label).build(), hangUp))
                .addAction(
                    NotificationCompat.Action.Builder(
                        if (muted) R.drawable.ic_call_mic_off else R.drawable.ic_call_mic,
                        if (muted) "Unmute" else "Mute",
                        mute,
                    ).build(),
                )
                .setCategory(NotificationCompat.CATEGORY_CALL)
                .build()
        }
    }

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        when (intent?.action) {
            ACTION_HANG_UP -> {
                CallController.emit?.invoke("hangupRequested", mapOf("source" to "notification"))
                CallController.end("notification")
                return START_NOT_STICKY
            }
            ACTION_MUTE -> {
                CallController.emit?.invoke(
                    "muteRequested",
                    mapOf("muted" to intent.getBooleanExtra(EXTRA_MUTED, !muted), "source" to "notification"),
                )
                return START_NOT_STICKY
            }
        }
        label = intent?.getStringExtra(EXTRA_LABEL) ?: "BawtHub"
        val manager = getSystemService(NotificationManager::class.java)
        if (manager.getNotificationChannel(CHANNEL) == null) {
            manager.createNotificationChannel(
                NotificationChannel(CHANNEL, "Voice calls", NotificationManager.IMPORTANCE_DEFAULT).apply {
                    setSound(null, null)
                    lockscreenVisibility = Notification.VISIBILITY_PUBLIC
                },
            )
        }
        val types = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            // A hands-free call (TASK-3383) has no Telecom call to back the phone-call type.
            if (intent?.getBooleanExtra(EXTRA_HANDS_FREE, false) == true) ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE
            else ServiceInfo.FOREGROUND_SERVICE_TYPE_PHONE_CALL or ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE
        } else {
            0
        }
        try {
            ServiceCompat.startForeground(this, NOTIFICATION_ID, build(this), types)
        } catch (e: RuntimeException) {
            // TASK-3383: a microphone service started from the background is refused.
            android.util.Log.w("CallService", "startForeground refused: $e")
            stopSelf()
            return START_NOT_STICKY
        }
        running = true
        return START_NOT_STICKY
    }

    override fun onDestroy() {
        running = false
        status = "Listening"
        muted = false
        super.onDestroy()
    }
}
