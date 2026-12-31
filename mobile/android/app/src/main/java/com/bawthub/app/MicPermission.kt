package com.bawthub.app

import android.Manifest
import android.content.Context
import android.content.pm.PackageManager
import android.os.Build
import androidx.activity.ComponentActivity
import androidx.activity.result.contract.ActivityResultContracts
import androidx.core.content.ContextCompat

/**
 * TASK-4874: asks for the microphone when a call or dictation first needs it,
 * never when the app opens. What a call works without is asked for along with
 * it, once each: nearby devices (call routing to cars and headsets) and, for a
 * hands-free call, notifications. Android shows a phone call's ongoing notice
 * (Mute, Hang up) without that permission, but not a hands-free call's.
 *
 * Construct in onCreate (it registers an activity-result launcher); use on the main thread.
 */
class MicPermission(private val activity: ComponentActivity) {
    private val waiting = mutableListOf<(Boolean) -> Unit>()

    private val prompt = activity.registerForActivityResult(ActivityResultContracts.RequestMultiplePermissions()) {
        val answered = waiting.toList()
        waiting.clear()
        val allowed = has(Manifest.permission.RECORD_AUDIO)
        answered.forEach { it(allowed) }
    }

    /** Runs [then] with whether the mic is allowed: at once, or when the user has answered. */
    fun ask(handsFree: Boolean = false, then: (Boolean) -> Unit) {
        val extras = buildList {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) add(Manifest.permission.BLUETOOTH_CONNECT)
            if (handsFree && Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) add(Manifest.permission.POST_NOTIFICATIONS)
        }.filter { !has(it) && !prefs().getBoolean(it, false) }
        val wanted = listOf(Manifest.permission.RECORD_AUDIO).filter { !has(it) } + extras
        if (wanted.isEmpty()) return then(true)
        waiting.add(then)
        if (waiting.size > 1) return // the prompt is up already
        prefs().edit().apply { extras.forEach { putBoolean(it, true) } }.apply()
        prompt.launch(wanted.toTypedArray())
    }

    private fun has(permission: String): Boolean =
        ContextCompat.checkSelfPermission(activity, permission) == PackageManager.PERMISSION_GRANTED

    /** The extras already asked for. */
    private fun prefs() = activity.getSharedPreferences("bawthub.permissions", Context.MODE_PRIVATE)
}
