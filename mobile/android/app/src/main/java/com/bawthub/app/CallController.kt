package com.bawthub.app

import android.content.Context
import android.net.Uri
import android.os.Build
import android.telecom.DisconnectCause
import android.util.Log
import androidx.core.content.ContextCompat
import androidx.core.telecom.CallAttributesCompat
import androidx.core.telecom.CallControlResult
import androidx.core.telecom.CallControlScope
import androidx.core.telecom.CallEndpointCompat
import androidx.core.telecom.CallsManager
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.launch

/**
 * Registers the web app's voice call with Android Telecom (Jetpack Core-Telecom),
 * so Android treats it as a phone call: it routes audio to the car's hands-free
 * or a headset like any call, pauses music, and forwards hang-up and mute from
 * the car, headset or lock screen. The call's audio itself stays in the WebView;
 * Telecom owns the route, so this code never touches AudioManager routing (it
 * only claims the call's audio mode: see CallAudioCheck).
 */
object CallController {
    private const val TAG = "BawtHubCall"
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main)

    /** Events for the web app: (name, data). Set by the plugin. */
    var emit: ((String, Map<String, Any?>) -> Unit)? = null

    private var callJob: Job? = null
    private var control: CallControlScope? = null
    private var endpoints: List<CallEndpointCompat> = emptyList()
    private var current: CallEndpointCompat? = null
    private var registered = false
    private var audioCheck: CallAudioCheck? = null

    val isActive: Boolean get() = callJob?.isActive == true

    fun isSupported(): Boolean = Build.VERSION.SDK_INT >= Build.VERSION_CODES.O

    private fun send(name: String, data: Map<String, Any?> = emptyMap()) {
        emit?.invoke(name, data)
    }

    private fun endpointInfo(e: CallEndpointCompat): Map<String, Any?> = mapOf(
        "id" to e.identifier.toString(),
        "name" to e.name.toString(),
        "type" to when (e.type) {
            CallEndpointCompat.TYPE_EARPIECE -> "earpiece"
            CallEndpointCompat.TYPE_BLUETOOTH -> "bluetooth"
            CallEndpointCompat.TYPE_WIRED_HEADSET -> "wired"
            CallEndpointCompat.TYPE_SPEAKER -> "speaker"
            CallEndpointCompat.TYPE_STREAMING -> "streaming"
            else -> "unknown"
        },
    )

    /**
     * After Android refuses or fails a call, starts are ignored until requests
     * stop for [RETRY_QUIET_MS]: older web apps re-request on every call-state
     * change, and each attempt re-shows Android's "call connecting" dialog.
     */
    private const val RETRY_QUIET_MS = 30_000L
    private var refusedUntil = 0L

    private fun refuseRetries() {
        refusedUntil = System.currentTimeMillis() + RETRY_QUIET_MS
    }

    /** Starts an outgoing call labelled with the bot's name. Returns false if one is already up. */
    fun start(context: Context, label: String): Boolean {
        if (isActive) return false
        if (System.currentTimeMillis() < refusedUntil) {
            refuseRetries()
            return false
        }
        userRouted = false
        val app = context.applicationContext
        val manager = CallsManager(app)
        if (!registered) {
            manager.registerAppWithTelecom(CallsManager.CAPABILITY_BASELINE)
            registered = true
        }
        val attributes = CallAttributesCompat(
            displayName = label,
            address = Uri.fromParts("bawthub", label, null),
            direction = CallAttributesCompat.DIRECTION_OUTGOING,
            callType = CallAttributesCompat.CALL_TYPE_AUDIO_CALL,
            callCapabilities = CallAttributesCompat.SUPPORTS_SET_INACTIVE,
        )
        send("callState", mapOf("state" to "connecting", "label" to label))
        // The call speaks for itself: any reply already playing stops now.
        PlaybackLock.acquire(PlaybackLock.CALL, null)
        ShellPlugin.calmFrameRate(true)
        callJob = scope.launch {
            try {
                manager.addCall(
                    attributes,
                    onAnswer = { },
                    // Hang-up from the car, a headset, a watch or the system call UI.
                    onDisconnect = {
                        send("hangupRequested", mapOf("source" to "system"))
                        finish()
                    },
                    onSetActive = { send("callState", mapOf("state" to "active")) },
                    onSetInactive = { send("callState", mapOf("state" to "held")) },
                ) {
                    control = this
                    launch {
                        when (val result = setActive()) {
                            is CallControlResult.Success -> {
                                send("callState", mapOf("state" to "active", "label" to label))
                                audioCheck = CallAudioCheck(app).also { it.start() }
                                ContextCompat.startForegroundService(app, CallService.intent(app, label))
                            }
                            is CallControlResult.Error -> {
                                Log.w(TAG, "setActive failed: ${result.errorCode}")
                                send("callState", mapOf("state" to "error", "reason" to "set_active_${result.errorCode}"))
                                // Don't leave it stuck "connecting": that blocks every later call.
                                refuseRetries()
                                disconnect(DisconnectCause(DisconnectCause.ERROR))
                                finish()
                            }
                        }
                    }
                    launch {
                        currentCallEndpoint.collect {
                            send("route", mapOf("current" to endpointInfo(it)))
                            current = it
                            preferSpeaker()
                        }
                    }
                    launch {
                        availableEndpoints.collect { list ->
                            endpoints = list
                            preferSpeaker()
                            send("routes", mapOf("available" to list.map(::endpointInfo)))
                        }
                    }
                    launch { isMuted.collect { send("muted", mapOf("muted" to it)) } }
                }
            } catch (e: CancellationException) {
                // Ended normally: the call scope's collectors run until cancelled.
            } catch (e: Exception) {
                Log.w(TAG, "call failed", e)
                refuseRetries()
                send("callState", mapOf("state" to "error", "reason" to (e.message ?: e.javaClass.simpleName)))
            } finally {
                audioCheck?.stop()
                audioCheck = null
                control = null
                endpoints = emptyList()
                current = null
                app.stopService(CallService.intent(app, label))
                send("callState", mapOf("state" to "ended"))
                PlaybackLock.release(PlaybackLock.CALL)
                ShellPlugin.calmFrameRate(false)
            }
        }
        return true
    }

    /** Ends the call from the app side (the web app hung up). */
    fun end() {
        val c = control
        if (c == null) {
            callJob?.cancel()
            return
        }
        scope.launch {
            c.disconnect(DisconnectCause(DisconnectCause.LOCAL))
            finish()
        }
    }

    /** Telecom has dropped the call; stop its collectors so the cleanup runs. */
    private fun finish() {
        val job = callJob ?: return
        scope.launch { job.cancel() }
    }

    /** The user picked a route this call; stop moving it to the speaker for them. */
    private var userRouted = false

    /**
     * A call is held at arm's length or sits in a mount, not at the ear, so it
     * plays from the loudspeaker unless a headset, Bluetooth device or car is
     * connected (Telecom picks those itself). Telecom starts a call on the
     * earpiece and falls back to it when Bluetooth drops, so move it then.
     */
    private fun preferSpeaker() {
        val c = control ?: return
        if (userRouted || current?.type != CallEndpointCompat.TYPE_EARPIECE) return
        // A car, Bluetooth or wired headset is there: leave the choice to Telecom.
        if (endpoints.any { it.type == CallEndpointCompat.TYPE_BLUETOOTH || it.type == CallEndpointCompat.TYPE_WIRED_HEADSET }) return
        val speaker = endpoints.firstOrNull { it.type == CallEndpointCompat.TYPE_SPEAKER } ?: return
        scope.launch {
            val result = c.requestEndpointChange(speaker)
            if (result is CallControlResult.Error) Log.w(TAG, "speaker route failed: ${result.errorCode}")
        }
    }

    /** Asks Telecom to move the call to another endpoint (speaker, earpiece, Bluetooth). */
    fun selectRoute(id: String, done: (Boolean) -> Unit) {
        val c = control
        val target = endpoints.firstOrNull { it.identifier.toString() == id }
        if (c == null || target == null) {
            done(false)
            return
        }
        userRouted = true
        scope.launch { done(c.requestEndpointChange(target) is CallControlResult.Success) }
    }
}
