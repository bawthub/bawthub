package com.bawthub.app

import android.content.Context
import android.content.Intent
import android.media.AudioAttributes
import android.media.AudioFocusRequest
import android.media.AudioManager
import android.net.Uri
import android.util.Base64
import androidx.core.content.pm.ShortcutManagerCompat
import com.getcapacitor.JSArray
import com.getcapacitor.JSObject
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.CapacitorPlugin
import org.json.JSONObject

/**
 * The one bridge between the web app and the phone. The contract is additive:
 * methods may be added, existing ones never change meaning. The web app reads
 * `info().capabilities` and falls back to browser behavior for anything missing.
 * See mobile/README.md for the contract.
 */
@CapacitorPlugin(name = "BawtHubShell")
class ShellPlugin : Plugin() {
    companion object {
        const val SHELL_API = 1
        val CAPABILITIES = listOf("call", "audioFocus", "assist", "autoplay", "signIn", "share", "assistSheet", "servers", "dictate", "assistLevel", "playbackLock", "soundMode", "haptic")

        /** An OS entry (assistant button) that arrived before the web app was listening. */
        @Volatile var pendingAction: String? = null
        /** The main app's plugin; the assistant sheet has its own (assistInstance). */
        @Volatile var instance: ShellPlugin? = null
        @Volatile var assistInstance: ShellPlugin? = null

        fun deliverAction(action: String) {
            if (instance?.emitAction(action) != true) pendingAction = action
        }

        /** The assistant sheet's speech state, to its page. */
        fun emitAssist(sheet: AssistActivity, state: Map<String, Any?>) {
            val p = assistInstance ?: return
            if (p.activity !== sheet) return
            p.notifyListeners("assistSpeech", p.toJs(state))
        }

        /** The sheet's mic loudness (0..1), for its listening orb. */
        fun emitAssistLevel(sheet: AssistActivity, level: Float) {
            val p = assistInstance ?: return
            if (p.activity !== sheet) return
            p.notifyListeners("assistLevel", JSObject().put("level", level.toDouble()))
        }

        /**
         * During a call the app asks for 60 Hz instead of the screen's 120: a
         * call screen barely moves, and at full rate the web view's drawing kept
         * the phone hot for the whole call. 0 hands the choice back to Android.
         */
        fun calmFrameRate(inCall: Boolean) {
            val a = instance?.activity ?: return
            a.runOnUiThread {
                val lp = a.window.attributes
                val want = if (inCall) 60f else 0f
                if (lp.preferredRefreshRate == want) return@runOnUiThread
                lp.preferredRefreshRate = want
                a.window.attributes = lp
            }
        }
    }

    /** This page's surface in the playback lock. */
    private val surface: String get() = if (activity is AssistActivity) PlaybackLock.ASSIST else PlaybackLock.MAIN

    /** The lock went to another surface (or Stop): silence this page's reply. */
    fun emitPlaybackRevoked() {
        notifyListeners("playbackRevoked", JSObject())
    }

    /**
     * Asks to play a spoken reply (`{ turnId }`): `{ granted }`. Refused when the
     * same reply already played on the other surface, or the main app is off
     * screen; otherwise the current player is stopped and this page plays.
     */
    @PluginMethod
    fun playbackAcquire(call: PluginCall) {
        val turnId = call.getString("turnId")?.takeIf { it.isNotBlank() }
        // TASK-2966: on silent, the main app doesn't read replies aloud unless
        // earbuds, a car or a headset are connected. A reply the user taps to
        // hear (no turn id) and the assistant sheet the user opened still play.
        if (surface == PlaybackLock.MAIN && turnId != null && SoundMode.quiet(context)) {
            call.resolve(JSObject().put("granted", false))
            return
        }
        call.resolve(JSObject().put("granted", PlaybackLock.acquire(surface, turnId)))
    }

    /** This page's reply finished or was stopped. */
    @PluginMethod
    fun playbackRelease(call: PluginCall) {
        PlaybackLock.release(surface)
        call.resolve()
    }

    /** Stop every spoken reply, on every surface. */
    @PluginMethod
    fun playbackStopAll(call: PluginCall) {
        PlaybackLock.stopAll()
        call.resolve()
    }

    fun emitAction(action: String): Boolean {
        if (!hasListeners("action")) return false
        notifyListeners("action", JSObject().put("action", action))
        return true
    }

    private var focusRequest: AudioFocusRequest? = null

    override fun load() {
        // The sheet runs its own bridge beside the main app's; only the main
        // app's plugin owns calls and OS entry actions.
        if (activity is AssistActivity) {
            assistInstance = this
            return
        }
        instance = this
        CallController.emit = { name, data -> notifyListeners(name, toJs(data)) }
        stopSoundWatch = SoundMode.watch(context) { notifyListeners("soundMode", toJs(it)) }
    }

    private var stopSoundWatch: (() -> Unit)? = null

    /** TASK-2966: `{ ringer: "normal" | "vibrate" | "silent", privateOutput }`; changes follow as `soundMode`. */
    @PluginMethod
    fun soundMode(call: PluginCall) {
        call.resolve(toJs(SoundMode.snapshot(context)))
    }

    /** TASK-2966: a short vibration (`{ pattern: [off, on, off, on, ...] }` in ms) in place of a chime. */
    @PluginMethod
    fun haptic(call: PluginCall) {
        val pattern = call.getArray("pattern")?.toList<Any>()?.mapNotNull { (it as? Number)?.toLong() }
            ?.map { it.coerceIn(0L, 1000L) }?.take(16)
        if (pattern.isNullOrEmpty()) {
            call.reject("pattern is required")
            return
        }
        Haptics.play(context, pattern.toLongArray())
        call.resolve()
    }

    private val sheet: AssistActivity? get() = activity as? AssistActivity

    /** The sheet's speech so far (`{ state, text?, error? }`); events follow as `assistSpeech`. */
    @PluginMethod
    fun assistState(call: PluginCall) {
        val s = sheet
        if (s == null) {
            call.reject("Not the assistant sheet")
            return
        }
        call.resolve(toJs(s.speech.state))
    }

    /** Listen for another question. */
    @PluginMethod
    fun assistListen(call: PluginCall) {
        val s = sheet ?: return call.reject("Not the assistant sheet")
        s.runOnUiThread { s.speech.start() }
        call.resolve()
    }

    /** The sheet's height to fit the page (`{ height }` in CSS px). */
    @PluginMethod
    fun assistResize(call: PluginCall) {
        val s = sheet ?: return call.reject("Not the assistant sheet")
        val h = call.getInt("height") ?: return call.reject("height required")
        s.runOnUiThread { s.resizeSheet(h) }
        call.resolve()
    }

    /** Closes the sheet, back to whatever was on screen. */
    @PluginMethod
    fun assistClose(call: PluginCall) {
        val s = sheet ?: return call.reject("Not the assistant sheet")
        call.resolve()
        s.runOnUiThread { s.finish() }
    }

    /** Continues as a full call with the assistant bot in the main app. */
    @PluginMethod
    fun assistToCall(call: PluginCall) {
        val s = sheet ?: return call.reject("Not the assistant sheet")
        call.resolve()
        s.runOnUiThread { s.continueAsCall() }
    }

    /**
     * Composer dictation by Android's speech recognizer, the same one the
     * assistant sheet uses; `dictation` events carry `{ state, text?, error? }`
     * (see AssistSpeech). Keeps listening through pauses until dictateStop.
     */
    private var dictation: AssistSpeech? = null

    @PluginMethod
    fun dictateStart(call: PluginCall) {
        val a = activity ?: return call.reject("No activity")
        a.runOnUiThread {
            val d = dictation ?: AssistSpeech(a, continuous = true) { notifyListeners("dictation", toJs(it)) }.also { dictation = it }
            d.start()
        }
        call.resolve()
    }

    /** Drops native dictation so the web view can open the mic (a call is starting). */
    fun releaseNativeMic() {
        activity?.runOnUiThread { dictation?.stop() }
    }

    /** Ends dictation; with `cancel` the words heard so far are dropped. */
    @PluginMethod
    fun dictateStop(call: PluginCall) {
        val cancel = call.getBoolean("cancel", false) == true
        activity?.runOnUiThread { if (cancel) dictation?.stop() else dictation?.finish() }
        call.resolve()
    }

    override fun handleOnDestroy() {
        stopSoundWatch?.invoke()
        stopSoundWatch = null
        dictation?.stop()
        dictation = null
        if (assistInstance === this) {
            assistInstance = null
            PlaybackLock.release(PlaybackLock.ASSIST)
        }
        super.handleOnDestroy()
    }

    private val main: MainActivity? get() = activity as? MainActivity

    // Sign-in pages leave the server; send them to the system browser instead.
    override fun shouldOverrideLoad(url: Uri): Boolean? {
        sheet?.let { s ->
            // Signed out: sign in from the main app, not the sheet.
            val server = Uri.parse(bridge.serverUrl ?: bridge.appUrl)
            if (!SignIn.isSignInRedirect(url, server)) return null
            s.runOnUiThread {
                s.startActivity(Intent(s, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
                s.finish()
            }
            return true
        }
        val m = main ?: return null
        if (!SignIn.isSignInRedirect(url, m.serverUri())) return null
        m.signIn.start()
        return true
    }

    /** Lets the web app start a sign-in itself (for example after a 401). */
    @PluginMethod
    fun signIn(call: PluginCall) {
        val m = main
        if (m == null) {
            call.reject("Sign-in isn't available here")
            return
        }
        m.runOnUiThread { m.signIn.start() }
        call.resolve()
    }

    internal fun toJs(data: Map<String, Any?>): JSObject {
        val out = JSObject()
        for ((k, v) in data) out.put(k, toJsValue(v))
        return out
    }

    private fun toJsValue(v: Any?): Any? = when (v) {
        is Map<*, *> -> JSONObject().also { o -> v.forEach { (k, x) -> o.put(k.toString(), toJsValue(x)) } }
        is List<*> -> JSArray().also { a -> v.forEach { a.put(toJsValue(it)) } }
        else -> v
    }

    @PluginMethod
    fun info(call: PluginCall) {
        val pkg = context.packageManager.getPackageInfo(context.packageName, 0)
        call.resolve(
            JSObject()
                .put("shellApi", SHELL_API)
                .put("appVersion", pkg.versionName)
                .put("platform", "android")
                .put("capabilities", JSArray(CAPABILITIES))
                .put("callSupported", CallController.isSupported()),
        )
    }

    @PluginMethod
    fun startCall(call: PluginCall) {
        val label = call.getString("label")?.takeIf { it.isNotBlank() } ?: "BawtHub"
        try {
            call.resolve(JSObject().put("started", CallController.start(context, label)))
        } catch (e: Exception) {
            call.reject(e.message ?: "Could not register the call", e)
        }
    }

    @PluginMethod
    fun endCall(call: PluginCall) {
        CallController.end()
        call.resolve()
    }

    @PluginMethod
    fun selectRoute(call: PluginCall) {
        val id = call.getString("id")
        if (id == null) {
            call.reject("id is required")
            return
        }
        CallController.selectRoute(id) { ok -> call.resolve(JSObject().put("ok", ok)) }
    }

    /**
     * Spoken replies outside a call: "pause" asks other apps' music to pause,
     * "duck" asks it to play quieter, "release" lets it resume.
     */
    @PluginMethod
    fun audioFocus(call: PluginCall) {
        val audio = context.getSystemService(Context.AUDIO_SERVICE) as AudioManager
        focusRequest?.let { audio.abandonAudioFocusRequest(it) }
        focusRequest = null
        val gain = when (call.getString("mode")) {
            "pause" -> AudioManager.AUDIOFOCUS_GAIN_TRANSIENT
            "duck" -> AudioManager.AUDIOFOCUS_GAIN_TRANSIENT_MAY_DUCK
            else -> null
        }
        if (gain == null) {
            call.resolve(JSObject().put("granted", false))
            return
        }
        val request = AudioFocusRequest.Builder(gain)
            .setAudioAttributes(
                AudioAttributes.Builder()
                    .setUsage(AudioAttributes.USAGE_ASSISTANT)
                    .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
                    .build(),
            )
            .setOnAudioFocusChangeListener { }
            .build()
        val granted = audio.requestAudioFocus(request) == AudioManager.AUDIOFOCUS_REQUEST_GRANTED
        if (granted) focusRequest = request
        call.resolve(JSObject().put("granted", granted))
    }

    /** `{ current, servers: [{ name, url }] }`: the servers this build can open. */
    @PluginMethod
    fun servers(call: PluginCall) {
        val list = JSArray()
        Servers.list(context).forEach { list.put(JSObject().put("name", it.name).put("url", it.url)) }
        call.resolve(JSObject().put("current", Servers.current(context).url).put("servers", list))
    }

    /** Switches the app to another offered server and reloads onto it. */
    @PluginMethod
    fun setServer(call: PluginCall) {
        val m = main ?: return call.reject("Only the main app switches servers")
        val url = call.getString("url") ?: return call.reject("url required")
        if (url == Servers.current(context).url) return call.resolve()
        if (!Servers.choose(context, url)) return call.reject("This app doesn't offer that server")
        call.resolve()
        // A new config means a new bridge: rebuild the activity on the chosen server.
        m.runOnUiThread { m.recreate() }
    }

    /** Returns and clears an OS entry action that arrived before the web app loaded. */
    @PluginMethod
    fun takePendingAction(call: PluginCall) {
        val action = pendingAction
        pendingAction = null
        call.resolve(JSObject().put("action", action))
    }

    /**
     * Returns and clears what was last shared into the app (or the bot whose
     * shortcut was tapped): `{ bot, text, files: [{ name, type, data }] }`,
     * data as base64; `{}` when nothing is waiting.
     */
    @PluginMethod
    fun takePendingShare(call: PluginCall) {
        val p = Share.pending
        Share.pending = null
        if (p == null) {
            call.resolve(JSObject())
            return
        }
        val files = JSArray()
        for (f in p.files) {
            try {
                files.put(
                    JSObject()
                        .put("name", f.name)
                        .put("type", f.type)
                        .put("data", Base64.encodeToString(f.file.readBytes(), Base64.NO_WRAP)),
                )
            } finally {
                f.file.delete()
            }
        }
        call.resolve(JSObject().put("bot", p.bot).put("text", p.text).put("files", files))
    }

    /** Publishes Direct Share targets: `{ bots: [{ id, name }] }`, most used first. */
    @PluginMethod
    fun setShareTargets(call: PluginCall) {
        val list = call.getArray("bots")?.toList<JSONObject>().orEmpty()
            .mapNotNull { o -> o.optString("id").takeIf { it.isNotBlank() }?.let { it to o.optString("name", it) } }
        try {
            Share.publish(context, list)
            call.resolve()
        } catch (e: Exception) {
            call.reject(e.message ?: "Could not publish share targets", e)
        }
    }

    /** Tells Android a bot was just used, so its share target ranks higher. */
    @PluginMethod
    fun shareTargetUsed(call: PluginCall) {
        call.getString("id")?.let { ShortcutManagerCompat.reportShortcutUsed(context, Share.shortcutId(it)) }
        call.resolve()
    }
}
