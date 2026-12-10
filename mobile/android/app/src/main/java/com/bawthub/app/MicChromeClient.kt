package com.bawthub.app

import android.Manifest
import android.content.pm.PackageManager
import android.webkit.PermissionRequest
import androidx.activity.result.contract.ActivityResultContracts
import androidx.core.content.ContextCompat
import com.getcapacitor.Bridge
import com.getcapacitor.BridgeWebChromeClient

/**
 * Grants the web page's microphone (getUserMedia audio) on RECORD_AUDIO.
 *
 * Before granting, it stops the app's own native speech recognizer (composer
 * dictation), so the web mic never finds the capture device already held by it.
 * The manifest must keep MODIFY_AUDIO_SETTINGS: Chromium can't open a mic
 * stream without it (NotReadableError "Could not start audio source").
 *
 * Construct in onCreate (it registers an activity-result launcher).
 */
class MicChromeClient(private val bridge: Bridge) : BridgeWebChromeClient(bridge) {
    private var pending: PermissionRequest? = null

    private val askMic = bridge.activity.registerForActivityResult(ActivityResultContracts.RequestPermission()) { granted ->
        val request = pending ?: return@registerForActivityResult
        pending = null
        if (granted) request.grant(arrayOf(PermissionRequest.RESOURCE_AUDIO_CAPTURE)) else request.deny()
    }

    override fun onPermissionRequest(request: PermissionRequest) {
        val resources = request.resources.toList()
        // Camera or anything else: Capacitor's normal handling.
        if (resources != listOf(PermissionRequest.RESOURCE_AUDIO_CAPTURE)) return super.onPermissionRequest(request)
        (bridge.getPlugin("BawtHubShell")?.instance as? ShellPlugin)?.releaseNativeMic()
        val has = ContextCompat.checkSelfPermission(bridge.context, Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED
        // A starting call opens the mic only after music has paused and the call owns its audio mode.
        if (has) return CallController.whenMusicPaused { request.grant(arrayOf(PermissionRequest.RESOURCE_AUDIO_CAPTURE)) }
        pending?.deny()
        pending = request
        askMic.launch(Manifest.permission.RECORD_AUDIO)
    }
}
