package com.bawthub.app

import android.content.Context
import android.media.AudioManager
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.util.Log

/**
 * Keeps Android in normal media audio outside a BawtHub call, so previews,
 * read-aloud and replies play on the loudspeaker or Bluetooth, never the
 * earpiece.
 *
 * The web view switches the phone to call audio (MODE_IN_COMMUNICATION)
 * while the page's mic is open, and puts back the mode it found when the mic
 * closes. A call's mic opens after Telecom has already set call audio, so
 * when the page lets go of the mic after hang-up it "restores" call audio
 * that Telecom had just cleared, and every later sound plays like a call.
 */
object AudioModeGuard {
    private const val TAG = "BawtHubAudioMode"
    private val main = Handler(Looper.getMainLooper())
    /** Watch only this long after our call ends, so other apps' calls are never touched. */
    private const val WATCH_MS = 15_000L
    private var audio: AudioManager? = null
    @Volatile private var watchUntil = 0L

    fun install(context: Context) {
        if (audio != null) return
        val am = context.applicationContext.getSystemService(AudioManager::class.java) ?: return
        audio = am
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            am.addOnModeChangedListener({ main.post(it) }) { mode ->
                if (mode != AudioManager.MODE_NORMAL && System.currentTimeMillis() < watchUntil) main.post(::check)
            }
        }
    }

    /** A call just ended: settle now, and again as the page releases its mic. */
    fun callEnded() {
        watchUntil = System.currentTimeMillis() + WATCH_MS
        main.post(::check)
        main.postDelayed(::check, 1500)
        main.postDelayed(::check, 4000)
    }

    private fun check() {
        val am = audio ?: return
        if (CallController.isActive || am.mode == AudioManager.MODE_NORMAL) return
        // Another app's real call (phone, Meet) owns the mode: leave it alone.
        if (am.mode == AudioManager.MODE_IN_CALL || am.mode == AudioManager.MODE_RINGTONE) return
        Log.i(TAG, "no BawtHub call; mode ${am.mode} -> normal")
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) am.clearCommunicationDevice()
        @Suppress("DEPRECATION")
        am.isSpeakerphoneOn = false
        am.mode = AudioManager.MODE_NORMAL
    }
}
