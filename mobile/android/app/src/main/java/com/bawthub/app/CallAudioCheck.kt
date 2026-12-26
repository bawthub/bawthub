package com.bawthub.app

import android.content.Context
import android.media.AudioDeviceInfo
import android.media.AudioManager
import android.media.AudioRecordingConfiguration
import android.os.Build
import android.os.Handler
import android.os.Looper
import androidx.core.telecom.CallEndpointCompat
import org.json.JSONArray
import org.json.JSONObject

/**
 * During a phone-app call, makes sure the WebView's mic isn't silenced by
 * Android and reports what the mic is doing to the server log as `[callnative]`.
 *
 * Android silences an app's recording during a call unless that app owns the
 * call's audio mode, and then hands it only zeros (the web call hears nothing
 * though the mic looks live). Telecom may set the mode itself, so the app
 * claims MODE_IN_COMMUNICATION once the call is active, without touching the route.
 * Recording changes (silenced or not, source, input device) are logged as they happen.
 *
 * Every claim is handed back at hang-up. A call mode or Bluetooth call link left
 * over from the last call made the next call's mic open on that dead link and
 * record only zeros, so [resetLeftovers] also clears any before a call starts.
 */
class CallAudioCheck(private val context: Context) {
    private val audio = context.getSystemService(Context.AUDIO_SERVICE) as AudioManager

    private val main = Handler(Looper.getMainLooper())
    private var ended = false

    private val callback = object : AudioManager.AudioRecordingCallback() {
        override fun onRecordingConfigChanged(configs: MutableList<AudioRecordingConfiguration>) {
            log("recording", JSONObject().put("recordings", describe(configs)))
            // The web view's mic track closing after hang-up can put the call mode back.
            if (ended && configs.isEmpty()) recheck("track-ended")
        }
    }

    /** The endpoint Telecom last reported; the device actually playing must match it. */
    private var expected: CallEndpointCompat? = null

    /**
     * Called when the device Android actually plays the call on differs from
     * the endpoint Telecom reports (TASK-3100: Telecom said speaker while a late
     * earpiece setting won, so the toggle showed Speaker over earpiece audio).
     */
    var onMismatch: (() -> Unit)? = null

    private val deviceListener: Any? =
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) AudioManager.OnCommunicationDeviceChangedListener {
            verifySoon()
        } else null

    private val settled = Runnable { verify() }

    /** Telecom's endpoint and the device change in either order, up to about 0.75 s apart; judge once both settle. */
    private fun verifySoon() {
        main.removeCallbacks(settled)
        main.postDelayed(settled, 1_000)
    }

    /** True when the device playing the call is the one [endpoint] stands for (or it can't be told). */
    fun matches(endpoint: CallEndpointCompat?): Boolean {
        if (endpoint == null || Build.VERSION.SDK_INT < Build.VERSION_CODES.S) return true
        val types = typesFor(endpoint) ?: return true
        val actual = audio.communicationDevice ?: return true
        return actual.type in types
    }

    /** Checks the real device against Telecom's endpoint and reports a mismatch. */
    private fun verify() {
        if (ended) return
        val e = expected ?: return
        if (matches(e)) return
        log("route-mismatch", JSONObject().put("endpoint", e.type).put("commDevice", commDevice(audio)))
        onMismatch?.invoke()
    }

    fun start() {
        live = this
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            audio.addOnCommunicationDeviceChangedListener(context.mainExecutor, deviceListener as AudioManager.OnCommunicationDeviceChangedListener)
        }
        val before = audio.mode
        // Set even when already in call mode: setting it makes this app, not
        // Telecom, the mode's owner, so its recording isn't silenced.
        audio.mode = AudioManager.MODE_IN_COMMUNICATION
        audio.registerAudioRecordingCallback(callback, Handler(Looper.getMainLooper()))
        log("active", JSONObject()
            .put("modeBefore", before)
            .put("mode", audio.mode)
            .put("commDevice", commDevice(audio))
            .put("recordings", describe(audio.activeRecordingConfigurations)))
    }

    /**
     * Once the app owns the call mode, Android takes the call's audio device
     * from the app's own request, not Telecom's: with none it falls back to the
     * earpiece while Telecom still reports Bluetooth. So the app asks for the
     * device of the endpoint Telecom chose, once per Telecom change. It only
     * mirrors Telecom and never asks Telecom to move, so it can't loop.
     */
    fun follow(endpoint: CallEndpointCompat?) {
        if (ended || endpoint == null || Build.VERSION.SDK_INT < Build.VERSION_CODES.S) return
        expected = endpoint
        verifySoon()
        val types = typesFor(endpoint) ?: return
        val before = audio.communicationDevice
        val candidates = audio.availableCommunicationDevices.filter { it.type in types }
        // Several Bluetooth devices: the one whose name Telecom shows.
        val want = candidates.firstOrNull { it.productName?.toString() == endpoint.name.toString() } ?: candidates.firstOrNull()
        val ok = when {
            want == null -> false
            before?.id == want.id -> true
            else -> audio.setCommunicationDevice(want)
        }
        log("route-sync", JSONObject()
            .put("endpoint", endpoint.type)
            .put("want", want?.type ?: JSONObject.NULL)
            .put("commDeviceBefore", before?.type ?: JSONObject.NULL)
            .put("ok", ok)
            .put("commDevice", commDevice(audio)))
    }

    /**
     * Hang-up. Telecom and the web view's closing track can put the call mode
     * back after this (earbuds then stay in mono call audio until the next
     * call), so the mode is checked again when the track ends and at 1.5 s and
     * 4 s, and handed back if it returned.
     */
    private fun typesFor(endpoint: CallEndpointCompat): Set<Int>? = when (endpoint.type) {
        CallEndpointCompat.TYPE_BLUETOOTH -> setOf(AudioDeviceInfo.TYPE_BLUETOOTH_SCO, AudioDeviceInfo.TYPE_BLE_HEADSET, AudioDeviceInfo.TYPE_BLE_SPEAKER)
        CallEndpointCompat.TYPE_SPEAKER -> setOf(AudioDeviceInfo.TYPE_BUILTIN_SPEAKER)
        CallEndpointCompat.TYPE_WIRED_HEADSET -> setOf(AudioDeviceInfo.TYPE_WIRED_HEADSET, AudioDeviceInfo.TYPE_WIRED_HEADPHONES, AudioDeviceInfo.TYPE_USB_HEADSET)
        CallEndpointCompat.TYPE_EARPIECE -> setOf(AudioDeviceInfo.TYPE_BUILTIN_EARPIECE)
        else -> null
    }

    fun stop() {
        ended = true
        onMismatch = null
        main.removeCallbacks(settled)
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            audio.removeOnCommunicationDeviceChangedListener(deviceListener as AudioManager.OnCommunicationDeviceChangedListener)
        }
        release(audio)
        log("ended", JSONObject().put("mode", audio.mode).put("commDevice", commDevice(audio)))
        main.postDelayed({ recheck("after-1.5s") }, 1_500)
        main.postDelayed({
            recheck("after-4s")
            audio.unregisterAudioRecordingCallback(callback)
        }, 4_000)
    }

    private fun recheck(reason: String) {
        if (live !== this) return // a newer call owns the audio now
        val mode = audio.mode
        val device = commDevice(audio)
        release(audio)
        log("recheck", JSONObject()
            .put("reason", reason)
            .put("modeBefore", mode)
            .put("commDeviceBefore", device)
            .put("mode", audio.mode)
            .put("commDevice", commDevice(audio)))
    }

    companion object {
        /** The latest call's check; an older call's late rechecks leave a newer call alone. */
        @Volatile private var live: CallAudioCheck? = null

        /** Gives the call mode and any call-audio device back to the phone. */
        private fun release(audio: AudioManager) {
            if (audio.mode != AudioManager.MODE_NORMAL) audio.mode = AudioManager.MODE_NORMAL
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) audio.clearCommunicationDevice()
        }

        /**
         * Before a new call: clears a call mode or call-audio device the last call left behind.
         * Not while this app is recording: the web page opens the starting call's mic before
         * the native call begins, so the mode it holds belongs to this call. Clearing it
         * dropped the route for half a second (mode 3 -> 0 -> 3) at every call start.
         * An app sees only its own recordings here.
         */
        fun resetLeftovers(context: Context) {
            live = null
            val audio = context.getSystemService(Context.AUDIO_SERVICE) as AudioManager
            val mode = audio.mode
            val device = commDevice(audio)
            val micOpen = audio.activeRecordingConfigurations.isNotEmpty()
            if (!micOpen) release(audio)
            log("start", JSONObject()
                .put("micOpen", micOpen)
                .put("modeBefore", mode)
                .put("commDeviceBefore", device)
                .put("mode", audio.mode)
                .put("commDevice", commDevice(audio)))
        }

        private fun commDevice(audio: AudioManager): Any =
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) audio.communicationDevice?.type ?: JSONObject.NULL else JSONObject.NULL

        private fun describe(configs: List<AudioRecordingConfiguration>): JSONArray {
            val list = JSONArray()
            for (c in configs) {
                val o = JSONObject().put("source", c.clientAudioSource).put("device", c.audioDevice?.type ?: JSONObject.NULL)
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) o.put("silenced", c.isClientSilenced)
                list.put(o)
            }
            return list
        }

        /** Posts one line to the server's client log through the page (its own session). */
        fun log(event: String, fields: JSONObject, prefix: String = "[callnative]") {
            val text = "$prefix " + fields.put("event", event).toString()
            val script = "fetch('/api/clog',{method:'POST',headers:{'content-type':'application/json'}," +
                "body:JSON.stringify({ua:navigator.userAgent,entries:[{ts:Date.now(),level:'info',url:location.pathname,text:" +
                JSONObject.quote(text) + "}]}),keepalive:true}).catch(function(){})"
            val view = ShellPlugin.instance?.getBridge()?.webView ?: return
            view.post { view.evaluateJavascript(script, null) }
        }
    }
}
