package com.bawthub.app

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.media.AudioDeviceCallback
import android.media.AudioDeviceInfo
import android.media.AudioManager
import android.os.Build
import android.os.Handler
import android.os.Looper
import androidx.core.content.ContextCompat

/**
 * TASK-2966: the phone's sound mode, so the app behaves like the rest of the
 * phone. On vibrate the call chimes become vibrations; on silent, replies are
 * not read aloud unless something private is listening (Bluetooth earbuds,
 * a car, a wired or USB headset). Calls and replies the user asks for still play.
 */
object SoundMode {
    private val PRIVATE_OUTPUTS: Set<Int> = buildSet {
        add(AudioDeviceInfo.TYPE_BLUETOOTH_A2DP)
        add(AudioDeviceInfo.TYPE_BLUETOOTH_SCO)
        add(AudioDeviceInfo.TYPE_WIRED_HEADSET)
        add(AudioDeviceInfo.TYPE_WIRED_HEADPHONES)
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) add(AudioDeviceInfo.TYPE_USB_HEADSET)
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) add(AudioDeviceInfo.TYPE_HEARING_AID)
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            add(AudioDeviceInfo.TYPE_BLE_HEADSET)
            add(AudioDeviceInfo.TYPE_BLE_SPEAKER)
        }
    }

    private fun audio(context: Context) = context.getSystemService(Context.AUDIO_SERVICE) as AudioManager

    fun ringer(context: Context): String = when (audio(context).ringerMode) {
        AudioManager.RINGER_MODE_SILENT -> "silent"
        AudioManager.RINGER_MODE_VIBRATE -> "vibrate"
        else -> "normal"
    }

    fun privateOutput(context: Context): Boolean =
        audio(context).getDevices(AudioManager.GET_DEVICES_OUTPUTS).any { it.type in PRIVATE_OUTPUTS }

    /** Read-aloud stays quiet: the phone is on silent and nothing private is connected. */
    fun quiet(context: Context): Boolean = ringer(context) == "silent" && !privateOutput(context)

    /** How a chime plays right now; the web's `chimeOutput` (soundMode.ts) is the same rule. */
    fun chimeOutput(context: Context): String = when {
        privateOutput(context) || ringer(context) == "normal" -> "sound"
        ringer(context) == "vibrate" -> "haptic"
        else -> "none"
    }

    fun snapshot(context: Context): Map<String, Any?> =
        mapOf("ringer" to ringer(context), "privateOutput" to privateOutput(context))

    /**
     * Calls [onChange] with a new snapshot whenever the ringer mode changes or
     * an output device connects or disconnects. Returns the unsubscribe.
     */
    fun watch(context: Context, onChange: (Map<String, Any?>) -> Unit): () -> Unit {
        val app = context.applicationContext
        val main = Handler(Looper.getMainLooper())
        val emit = { onChange(snapshot(app)) }
        val receiver = object : BroadcastReceiver() {
            override fun onReceive(c: Context?, intent: Intent?) = emit()
        }
        ContextCompat.registerReceiver(
            app, receiver, IntentFilter(AudioManager.RINGER_MODE_CHANGED_ACTION), ContextCompat.RECEIVER_NOT_EXPORTED,
        )
        val devices = object : AudioDeviceCallback() {
            override fun onAudioDevicesAdded(added: Array<out AudioDeviceInfo>?) = emit()
            override fun onAudioDevicesRemoved(removed: Array<out AudioDeviceInfo>?) = emit()
        }
        audio(app).registerAudioDeviceCallback(devices, main)
        return {
            runCatching { app.unregisterReceiver(receiver) }
            audio(app).unregisterAudioDeviceCallback(devices)
        }
    }
}
