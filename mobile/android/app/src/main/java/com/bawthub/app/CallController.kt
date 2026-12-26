package com.bawthub.app

import android.content.Context
import android.media.AudioAttributes
import android.media.AudioFocusRequest
import android.media.AudioManager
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
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.withTimeoutOrNull
import org.json.JSONObject

/**
 * Registers the web app's voice call with Android Telecom (Jetpack Core-Telecom),
 * so Android treats it as a phone call: it routes audio to the car's hands-free
 * or a headset like any call, pauses music, and forwards hang-up and mute from
 * the car, headset or lock screen. The call's audio itself stays in the WebView;
 * Telecom owns the route. The app claims the call's audio mode and then mirrors
 * Telecom's chosen endpoint as its call-audio device; it never picks one itself
 * (see CallAudioCheck).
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

    /**
     * Call start order: music is paused first (exclusive transient audio
     * focus, then until nothing plays or [MUSIC_WAIT_MS]), and only then does
     * the call claim the call audio mode and the web view get its mic. Switching
     * the mode under still-playing music sent it through call audio and confused
     * the route.
     */
    private const val MUSIC_WAIT_MS = 1_500L
    private const val MUSIC_QUIET_MS = 150L
    private var focus: AudioFocusRequest? = null
    private var musicGate: MutableList<() -> Unit>? = null
    private var startedAt = 0L

    /** Runs [open] (the web mic grant) once a starting call has paused music; at once otherwise. */
    fun whenMusicPaused(open: () -> Unit) {
        val queued = synchronized(this) { musicGate?.add(open) != null }
        if (!queued) open()
    }

    private fun openMusicGate() {
        val waiting = synchronized(this) { musicGate.also { musicGate = null } } ?: return
        waiting.forEach { it() }
    }

    private fun since(): Long = android.os.SystemClock.uptimeMillis() - startedAt

    private suspend fun pauseMusic(audio: AudioManager, media: Boolean = false) {
        val request = AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN_TRANSIENT_EXCLUSIVE)
            .setAudioAttributes(
                AudioAttributes.Builder()
                    .setUsage(if (media) AudioAttributes.USAGE_MEDIA else AudioAttributes.USAGE_VOICE_COMMUNICATION)
                    .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
                    .build(),
            )
            .setOnAudioFocusChangeListener { }
            .build()
        val granted = audio.requestAudioFocus(request) == AudioManager.AUDIOFOCUS_REQUEST_GRANTED
        if (granted) focus = request
        val musicBefore = audio.isMusicActive
        CallAudioCheck.log("focus", JSONObject().put("t", since()).put("granted", granted).put("musicActive", musicBefore))
        // Music counts as stopped only after MUSIC_QUIET_MS of silence: a fading
        // player can flicker inactive while its tail still plays.
        val deadline = since() + MUSIC_WAIT_MS
        var quietSince = -1L
        while (since() < deadline) {
            if (audio.isMusicActive) quietSince = -1L
            else if (quietSince < 0) quietSince = since()
            else if (since() - quietSince >= MUSIC_QUIET_MS) break
            delay(30)
        }
        val path = if (quietSince >= 0 && since() - quietSince >= MUSIC_QUIET_MS) "quiet" else "timeout"
        CallAudioCheck.log("music-paused", JSONObject().put("t", since()).put("path", path).put("musicActive", audio.isMusicActive))
    }

    private fun releaseFocus(app: Context) {
        val request = focus ?: return
        focus = null
        (app.getSystemService(Context.AUDIO_SERVICE) as AudioManager).abandonAudioFocusRequest(request)
    }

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
    /** This call is hands-free (TASK-3383): media audio and the phone's own mic, no Telecom call. */
    var handsFree = false
        private set

    /** [onEarpiece]: the user last chose the earpiece, so the call stays there (TASK-4142). */
    fun start(context: Context, label: String, handsFree: Boolean = false, onEarpiece: Boolean = false): Boolean {
        if (isActive) return false
        if (System.currentTimeMillis() < refusedUntil) {
            refuseRetries()
            return false
        }
        userRouted = false
        staysOnEarpiece = onEarpiece
        routeJob = null
        moving = false
        repairs = 0
        val app = context.applicationContext
        startedAt = android.os.SystemClock.uptimeMillis()
        synchronized(this) { musicGate = mutableListOf() }
        val manager = CallsManager(app)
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
        this.handsFree = handsFree
        if (handsFree) {
            callJob = scope.launch { runHandsFree(app, label) }
            return true
        }
        callJob = scope.launch {
            try {
                // Music first, then the call's audio mode, then the mic.
                pauseMusic(app.getSystemService(Context.AUDIO_SERVICE) as AudioManager)
                CallAudioCheck.resetLeftovers(app)
                if (!registered) {
                    manager.registerAppWithTelecom(CallsManager.CAPABILITY_BASELINE)
                    registered = true
                }
                manager.addCall(
                    attributes,
                    onAnswer = { },
                    // Hang-up from the car, a headset, a watch or the system call UI.
                    onDisconnect = { cause ->
                        // Logged with Android's reason, so a call that ends by itself can be explained.
                        CallAudioCheck.log("end", JSONObject().put("by", "system").put("t", since())
                            .put("code", cause.code).put("reason", cause.reason ?: JSONObject.NULL)
                            .put("label", cause.label?.toString() ?: JSONObject.NULL))
                        send("hangupRequested", mapOf("source" to "system", "code" to cause.code, "reason" to cause.reason))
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
                                audioCheck = CallAudioCheck(app).also {
                                    it.onMismatch = ::repairRoute
                                    it.start()
                                }
                                // Mic as soon as the call mode is set: route syncing can block.
                                CallAudioCheck.log("mic-open", JSONObject().put("t", since()))
                                openMusicGate()
                                // Already being moved: the move follows the endpoint it ends on.
                                if (!moving) audioCheck?.follow(current)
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
                            // TASK-3100: Bluetooth dropped to the earpiece (a car's call link failing).
                            fellFromBluetooth = current?.type == CallEndpointCompat.TYPE_BLUETOOTH && it.type == CallEndpointCompat.TYPE_EARPIECE
                            current = it
                            preferSpeaker()
                            // On its way to another output: the move reports where it ends.
                            if (!moving) audioCheck?.follow(it)
                            sendRoute()
                        }
                    }
                    launch {
                        availableEndpoints.collect { list ->
                            endpoints = list
                            preferSpeaker()
                            send("routes", mapOf("available" to list.map(::endpointInfo)))
                            sendRoute()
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
                openMusicGate()
                routeJob?.cancel()
                routeJob = null
                moving = false
                audioCheck?.stop()
                audioCheck = null
                releaseFocus(app)
                control = null
                endpoints = emptyList()
                current = null
                fellFromBluetooth = false
                app.stopService(CallService.intent(app, label))
                send("callState", mapOf("state" to "ended"))
                PlaybackLock.release(PlaybackLock.CALL)
                ShellPlugin.calmFrameRate(false)
            }
        }
        return true
    }

    /**
     * TASK-3383: a hands-free call is not a phone call. Android stays in its
     * normal audio mode, so the bot's voice plays as media (car or earbuds over
     * A2DP, or the speaker, at media volume) and the page records the phone's
     * own mic natively (ShellPlugin.callMicStart). Music still pauses first, and
     * the ongoing-call notification keeps the mic alive with the screen off.
     * There is no route to pick: media goes wherever Android sends it.
     */
    private suspend fun runHandsFree(app: Context, label: String) {
        try {
            pauseMusic(app.getSystemService(Context.AUDIO_SERVICE) as AudioManager, media = true)
            openMusicGate()
            CallAudioCheck.log("handsfree", JSONObject().put("t", since()))
            // Unlike a Telecom call, a microphone service has no background
            // exemption: started while the app isn't visible (behind the lock
            // screen) Android refuses it, which used to crash the app.
            try {
                ContextCompat.startForegroundService(app, CallService.intent(app, label, handsFree = true))
            } catch (e: IllegalStateException) {
                Log.w(TAG, "hands-free service refused: $e")
                send("callState", mapOf("state" to "error", "reason" to "handsfree_background"))
                return
            }
            send("callState", mapOf("state" to "active", "label" to label, "handsFree" to true))
            kotlinx.coroutines.awaitCancellation()
        } finally {
            openMusicGate()
            releaseFocus(app)
            handsFree = false
            app.stopService(CallService.intent(app, label))
            send("callState", mapOf("state" to "ended"))
            PlaybackLock.release(PlaybackLock.CALL)
            ShellPlugin.calmFrameRate(false)
        }
    }

    /** Ends the call from the app side (the web app hung up). */
    fun end(by: String = "app") {
        CallAudioCheck.log("end", JSONObject().put("by", by).put("t", since()))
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

    /**
     * Tells the page where the call plays. Held back until the outputs are known
     * and while the call is being moved, so the icon doesn't flash the earpiece
     * Telecom starts every call on (TASK-4142).
     */
    private fun sendRoute() {
        val e = current ?: return
        if (endpoints.isEmpty() || moving) return
        send("route", mapOf("current" to endpointInfo(e)))
    }

    /** The user picked a route this call; stop moving it to the speaker for them. */
    private var userRouted = false

    /** The user's saved choice is the earpiece. It doesn't hold when Bluetooth drops: that is a car, not an ear. */
    private var staysOnEarpiece = false

    /** The call is being moved to another output; the current endpoint is about to change. */
    private var moving = false
    private var routeJob: Job? = null

    /**
     * Moves the call through [steps], the last one being where it should play.
     * Each request waits for the device change before it to finish: Telecom skips
     * setting a device it reads as already playing, and mid-change it reads the
     * old one. Asked for the speaker while its own switch to the earpiece was
     * under way, it reported the speaker over earpiece sound (TASK-4142).
     * A newer move replaces this one, and it stops once [wanted] is false.
     */
    private fun move(
        c: CallControlScope,
        vararg steps: CallEndpointCompat,
        settled: Boolean = false,
        wanted: () -> Boolean = { true },
        done: (Boolean) -> Unit = {},
    ) {
        routeJob?.cancel()
        moving = true
        var ok = false
        val job = scope.launch(start = CoroutineStart.LAZY) {
            steps.forEachIndexed { i, step ->
                if (i > 0 || !settled) waitUntil { !wanted() || audioCheck?.matches(current) == true }
                if (!wanted()) return@launch
                ok = c.requestEndpointChange(step) is CallControlResult.Success
                if (!ok) return@launch
                waitUntil { current?.identifier == step.identifier }
            }
        }
        routeJob = job
        job.invokeOnCompletion {
            scope.launch {
                // Otherwise a newer move or the call's end owns the state now.
                if (routeJob === job) {
                    routeJob = null
                    moving = false
                    audioCheck?.follow(current)
                    sendRoute()
                }
                done(ok)
            }
        }
        job.start()
    }

    /** A device change takes up to about 0.75 s on a Galaxy Fold. */
    private suspend fun waitUntil(ready: () -> Boolean) {
        withTimeoutOrNull(1_500) { while (!ready()) delay(30) }
    }

    /** The last route change was Telecom dropping Bluetooth for the earpiece. */
    private var fellFromBluetooth = false

    /**
     * A call is held at arm's length or sits in a mount, not at the ear, so it
     * plays from the loudspeaker unless a headset, Bluetooth device or car is
     * connected (Telecom picks those itself). Telecom starts a call on the
     * earpiece and falls back to it when Bluetooth drops, so move it then.
     */
    private fun preferSpeaker() {
        val c = control ?: return
        if (moving) return
        val speaker = wantedSpeaker() ?: return
        // A headset or car that connects before the move wins.
        move(c, speaker, wanted = { current?.type == CallEndpointCompat.TYPE_SPEAKER || wantedSpeaker() != null })
    }

    /** The speaker, when the call sits on the earpiece and nothing better is connected or chosen. */
    private fun wantedSpeaker(): CallEndpointCompat? {
        if (userRouted || current?.type != CallEndpointCompat.TYPE_EARPIECE) return null
        if (staysOnEarpiece && !fellFromBluetooth) return null
        // A car, Bluetooth or wired headset is there: leave the choice to Telecom,
        // unless Telecom just fell back from Bluetooth to the earpiece itself.
        if (!fellFromBluetooth && endpoints.any { it.type == CallEndpointCompat.TYPE_BLUETOOTH || it.type == CallEndpointCompat.TYPE_WIRED_HEADSET }) return null
        return endpoints.firstOrNull { it.type == CallEndpointCompat.TYPE_SPEAKER }
    }

    private var repairs = 0

    /**
     * TASK-3100: the device Android plays the call on doesn't match Telecom's
     * endpoint (Telecom says speaker, audio comes from the earpiece), so the
     * route toggle would show a route that isn't real. The app can't set the
     * device itself while Telecom owns the call's audio, and Telecom ignores a
     * request for the endpoint it is already on. So tell it the endpoint that is
     * really playing, which moves no sound, then the wanted one. At most twice for
     * one route; if it still disagrees, the toggle shows the device actually playing.
     */
    private fun repairRoute() {
        val c = control ?: return
        val target = current ?: return
        val check = audioCheck ?: return
        if (moving) return
        val actual = endpoints.firstOrNull { it.type != target.type && check.matches(it) } ?: return
        if (repairs >= 2) {
            send("route", mapOf("current" to endpointInfo(actual)))
            return
        }
        repairs++
        CallAudioCheck.log("route-repair", JSONObject().put("endpoint", target.type).put("actual", actual.type).put("try", repairs))
        move(c, actual, target, settled = true)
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
        // Plugin calls arrive on their own thread; the route state lives on the main one.
        scope.launch {
            repairs = 0
            move(c, target, done = done)
        }
    }
}
