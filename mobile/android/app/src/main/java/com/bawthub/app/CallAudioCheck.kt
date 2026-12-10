package com.bawthub.app

import android.content.Context
import android.media.AudioManager
import android.media.AudioRecordingConfiguration
import android.os.Build
import android.os.Handler
import android.os.Looper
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
 */
class CallAudioCheck(context: Context) {
    private val audio = context.getSystemService(Context.AUDIO_SERVICE) as AudioManager
    private var claimedMode = false

    private val callback = object : AudioManager.AudioRecordingCallback() {
        override fun onRecordingConfigChanged(configs: MutableList<AudioRecordingConfiguration>) {
            log("recording", JSONObject().put("recordings", describe(configs)))
        }
    }

    fun start() {
        val before = audio.mode
        if (before != AudioManager.MODE_IN_COMMUNICATION) {
            audio.mode = AudioManager.MODE_IN_COMMUNICATION
            claimedMode = true
        } else {
            // Re-set by this app so it, not Telecom, is the mode's owner.
            audio.mode = AudioManager.MODE_IN_COMMUNICATION
        }
        audio.registerAudioRecordingCallback(callback, Handler(Looper.getMainLooper()))
        log("active", JSONObject()
            .put("modeBefore", before)
            .put("mode", audio.mode)
            .put("commDevice", commDevice())
            .put("recordings", describe(audio.activeRecordingConfigurations)))
    }

    fun stop() {
        audio.unregisterAudioRecordingCallback(callback)
        if (claimedMode && audio.mode == AudioManager.MODE_IN_COMMUNICATION) audio.mode = AudioManager.MODE_NORMAL
        claimedMode = false
    }

    private fun commDevice(): Any? =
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

    companion object {
        /** Posts one line to the server's client log through the page (its own session). */
        fun log(event: String, fields: JSONObject) {
            val text = "[callnative] " + fields.put("event", event).toString()
            val script = "fetch('/api/clog',{method:'POST',headers:{'content-type':'application/json'}," +
                "body:JSON.stringify({ua:navigator.userAgent,entries:[{ts:Date.now(),level:'info',url:location.pathname,text:" +
                JSONObject.quote(text) + "}]}),keepalive:true}).catch(function(){})"
            val view = ShellPlugin.instance?.getBridge()?.webView ?: return
            view.post { view.evaluateJavascript(script, null) }
        }
    }
}
