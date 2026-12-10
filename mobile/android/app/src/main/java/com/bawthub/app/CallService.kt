package com.bawthub.app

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
 * ongoing-call notification with a hang-up button.
 */
class CallService : Service() {
    companion object {
        private const val CHANNEL = "calls"
        private const val NOTIFICATION_ID = 2951
        private const val EXTRA_LABEL = "label"
        const val ACTION_HANG_UP = "com.bawthub.app.HANG_UP"

        fun intent(context: Context, label: String): Intent =
            Intent(context, CallService::class.java).putExtra(EXTRA_LABEL, label)
    }

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        if (intent?.action == ACTION_HANG_UP) {
            CallController.emit?.invoke("hangupRequested", mapOf("source" to "notification"))
            CallController.end("notification")
            return START_NOT_STICKY
        }
        val label = intent?.getStringExtra(EXTRA_LABEL) ?: "BawtHub"
        val manager = getSystemService(NotificationManager::class.java)
        if (manager.getNotificationChannel(CHANNEL) == null) {
            manager.createNotificationChannel(
                NotificationChannel(CHANNEL, "Voice calls", NotificationManager.IMPORTANCE_DEFAULT).apply {
                    setSound(null, null)
                },
            )
        }
        val open = PendingIntent.getActivity(
            this, 0,
            Intent(this, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP),
            PendingIntent.FLAG_IMMUTABLE,
        )
        val hangUp = PendingIntent.getService(
            this, 1,
            Intent(this, CallService::class.java).setAction(ACTION_HANG_UP),
            PendingIntent.FLAG_IMMUTABLE,
        )
        val notification = NotificationCompat.Builder(this, CHANNEL)
            .setSmallIcon(R.drawable.ic_call_notification)
            .setContentIntent(open)
            .setOngoing(true)
            .setStyle(NotificationCompat.CallStyle.forOngoingCall(Person.Builder().setName(label).build(), hangUp))
            .setCategory(NotificationCompat.CATEGORY_CALL)
            .build()
        val types = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            ServiceInfo.FOREGROUND_SERVICE_TYPE_PHONE_CALL or ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE
        } else {
            0
        }
        ServiceCompat.startForeground(this, NOTIFICATION_ID, notification, types)
        return START_NOT_STICKY
    }
}
