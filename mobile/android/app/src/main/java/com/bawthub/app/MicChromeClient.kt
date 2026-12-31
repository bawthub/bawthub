package com.bawthub.app

import android.webkit.PermissionRequest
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
 * Construct in onCreate (Capacitor's own client registers activity-result launchers).
 */
class MicChromeClient(private val bridge: Bridge, private val permission: MicPermission) : BridgeWebChromeClient(bridge) {
    override fun onPermissionRequest(request: PermissionRequest) {
        val resources = request.resources.toList()
        // Camera or anything else: Capacitor's normal handling.
        if (resources != listOf(PermissionRequest.RESOURCE_AUDIO_CAPTURE)) return super.onPermissionRequest(request)
        (bridge.getPlugin("BawtHubShell")?.instance as? ShellPlugin)?.releaseNativeMic()
        permission.ask { allowed ->
            // A starting call opens the mic only after music has paused and the call owns its audio mode.
            if (allowed) CallController.whenMusicPaused { request.grant(arrayOf(PermissionRequest.RESOURCE_AUDIO_CAPTURE)) }
            else request.deny()
        }
    }
}
