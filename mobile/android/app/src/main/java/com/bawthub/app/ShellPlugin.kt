package com.bawthub.app

import android.Manifest
import android.app.NotificationManager
import android.content.ActivityNotFoundException
import android.content.Context
import android.content.Intent
import android.media.AudioAttributes
import android.media.AudioFocusRequest
import android.media.AudioManager
import android.net.Uri
import android.os.Build
import android.provider.Settings
import android.util.Base64
import android.webkit.WebView
import android.webkit.RenderProcessGoneDetail
import android.widget.Toast
import androidx.activity.result.ActivityResult
import androidx.core.content.pm.ShortcutManagerCompat
import com.getcapacitor.JSArray
import com.getcapacitor.JSObject
import com.getcapacitor.PermissionState
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.WebViewListener
import com.getcapacitor.annotation.ActivityCallback
import com.getcapacitor.annotation.CapacitorPlugin
import com.getcapacitor.annotation.Permission
import com.getcapacitor.annotation.PermissionCallback
import org.json.JSONObject
import kotlin.concurrent.thread

/**
 * The one bridge between the web app and the phone. The contract is additive:
 * methods may be added, existing ones never change meaning. The web app reads
 * `info().capabilities` and falls back to browser behavior for anything missing.
 * See mobile/README.md for the contract.
 */
@CapacitorPlugin(
    name = "BawtHubShell",
    permissions = [Permission(alias = ShellPlugin.NOTIFICATIONS, strings = [Manifest.permission.POST_NOTIFICATIONS])],
)
class ShellPlugin : Plugin() {
    companion object {
        const val SHELL_API = 1
        /** Uploaded files (chat images and attachments) on the server. */
        private const val UPLOADS_PATH = "/api/chat/uploads/"
        val CAPABILITIES = listOf("call", "audioFocus", "assist", "autoplay", "signIn", "share", "servers", "dictate", "dictateAutoSend", "playbackLock", "soundMode", "haptic", "callStatus", "handsFree", "fullscreen", "startRoute", "push", "pushSeen", "download", "ring", "updateApp")
        const val NOTIFICATIONS = "notifications"

        /** An OS entry (assistant button) that arrived before the web app was listening. */
        @Volatile var pendingAction: String? = null
        /** The main app's plugin (the assistant sheet is native and has none). */
        @Volatile var instance: ShellPlugin? = null
        /** The bot for a pending "assist" action (the sheet's call button). */
        @Volatile var pendingBot: String? = null
        /** The page for a pending "open" action (a tapped notification). */
        @Volatile var pendingUrl: String? = null
        /** Until when the pending action may be taken (elapsedRealtime). */
        @Volatile private var pendingUntil: Long = 0L
        /**
         * TASK-3100: a pending action is for the page that is loading right now.
         * One left behind (no page took it) started a call with the assistant
         * bot by itself much later, when a background reload ran takePendingAction.
         */
        private const val PENDING_ACTION_TTL_MS = 20_000L
        /** An answered ring outlasts a slow cold start. */
        const val ANSWER_TTL_MS = 60_000L

        fun deliverAction(action: String, bot: String? = null, url: String? = null, ttlMs: Long = PENDING_ACTION_TTL_MS) {
            if (instance?.emitAction(action, bot, url) == true) return
            pendingAction = action
            pendingBot = bot
            pendingUrl = url
            pendingUntil = android.os.SystemClock.elapsedRealtime() + ttlMs
        }

        /**
         * TASK-2997: a call belongs to the page that started it. A reload or new
         * page loses that page's call, so hang up instead of leaving Android in a
         * call nobody controls: it kept the phone on call audio, and the next
         * call couldn't start its own, so its speaker button got no routes.
         * MainActivity hands this to Capacitor's bridge builder: a listener added
         * in [load] is dropped, because the finished bridge gets the builder's list.
         */
        val hangUpWithPage = object : WebViewListener() {
            override fun onPageStarted(webView: WebView) {
                if (CallController.isActive) CallController.end("page-reload")
                // The new page says which chats it shows.
                MessageNotification.showsChats(webView.context, emptySet())
            }

            // TASK-3461: when the page's renderer dies, its call has no owner
            // left either. Hang up so Android isn't stuck in a call that
            // swallows the mic for later dictation. Return false: the crash
            // handling stays as it was.
            override fun onRenderProcessGone(webView: WebView, detail: RenderProcessGoneDetail): Boolean {
                if (CallController.isActive) CallController.end("renderer-gone")
                return false
            }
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
    private val surface: String get() = PlaybackLock.MAIN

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

    fun emitAction(action: String, bot: String? = null, url: String? = null): Boolean {
        if (!hasListeners("action")) return false
        notifyListeners("action", JSObject().put("action", action).put("bot", bot).put("url", url))
        return true
    }

    /**
     * TASK-4260: this phone's notifications from the page's server:
     * `{ permission: "granted" | "denied" | "prompt", endpoint?, keys?, ringScreenBlocked? }`. Never asks.
     */
    @PluginMethod
    fun pushState(call: PluginCall) {
        val server = Servers.current(context).url
        Push.renew(context, server)
        call.resolve(pushAnswer(Push.device(context, server)))
    }

    fun emitPushChanged() = notifyListeners("pushChanged", JSObject())

    /** Asks permission if needed, then registers this phone under the server's key: `{ vapid }`. */
    @PluginMethod
    fun pushEnable(call: PluginCall) {
        if (call.getString("vapid").isNullOrBlank()) return call.reject("vapid is required")
        if (Push.allowed(context) == null) requestPermissionForAlias(NOTIFICATIONS, call, "pushAsked")
        else pushRegister(call)
    }

    @PermissionCallback
    private fun pushAsked(call: PluginCall) = pushRegister(call)

    private fun pushRegister(call: PluginCall) {
        if (Push.allowed(context) != true) return call.resolve(JSObject().put("permission", "denied"))
        val vapid = call.getString("vapid") ?: return call.reject("vapid is required")
        Push.enable(context, Servers.current(context).url, vapid) { call.resolve(pushAnswer(it)) }
    }

    /** Stops this server's notifications on this phone. */
    @PluginMethod
    fun pushDisable(call: PluginCall) {
        Push.disable(context, Servers.current(context).url)
        call.resolve()
    }

    /** The bots whose chats the page shows now (`{ bots }`): their notifications go while the app is on screen. */
    @PluginMethod
    fun pushSeen(call: PluginCall) {
        val bots = call.getArray("bots")?.toList<Any>()?.filterIsInstance<String>() ?: return call.reject("bots is required")
        MessageNotification.showsChats(context, bots.toSet())
        call.resolve()
    }

    /** An approval was decided (`{ approval }`): its notification goes. */
    @PluginMethod
    fun pushDecided(call: PluginCall) {
        val id = call.getString("approval") ?: return call.reject("approval is required")
        MessageNotification.approvalDecided(context, id)
        call.resolve()
    }

    private fun pushAnswer(device: Push.Device?): JSObject {
        val permission = when (Push.allowed(context)) {
            true -> "granted"
            false -> "denied"
            null -> if (getPermissionState(NOTIFICATIONS) == PermissionState.DENIED) "denied" else "prompt"
        }
        val out = JSObject().put("permission", permission)
        if (device != null) {
            out.put("endpoint", device.endpoint)
                .put("keys", JSObject().put("p256dh", device.p256dh).put("auth", device.auth))
        }
        if (ringScreenBlocked()) out.put("ringScreenBlocked", true)
        return out
    }

    /** Android 14 and later can keep an app's calls off the lock screen; they show as a notification then. */
    private fun ringScreenBlocked(): Boolean = Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE &&
        !context.getSystemService(NotificationManager::class.java).canUseFullScreenIntent()

    /** TASK-4242: opens Android's own switch for that; answers when the user is back. */
    @PluginMethod
    fun ringScreenSettings(call: PluginCall) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.UPSIDE_DOWN_CAKE) return call.resolve()
        val page = Intent(Settings.ACTION_MANAGE_APP_USE_FULL_SCREEN_INTENT, Uri.parse("package:${context.packageName}"))
        try {
            startActivityForResult(call, page, "ringScreenAnswer")
        } catch (e: ActivityNotFoundException) {
            call.reject("This phone has no setting for full-screen calls")
        }
    }

    @ActivityCallback
    private fun ringScreenAnswer(call: PluginCall?, @Suppress("UNUSED_PARAMETER") result: ActivityResult) {
        call?.resolve()
    }

    private var focusRequest: AudioFocusRequest? = null

    override fun load() {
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

    /**
     * TASK-3463: the profile menu's Full screen switch. WebView has no browser
     * full screen for the page itself, so the app hides the status and
     * navigation bars (a swipe from the edge shows them briefly). `{ on }`
     * resolves `{ on }`; changes follow as the `fullscreen` event.
     */
    @PluginMethod
    fun setFullscreen(call: PluginCall) {
        val a = activity as? MainActivity
        if (a == null) {
            call.reject("Full screen is only available in the main app")
            return
        }
        val on = call.getBoolean("on", false) == true
        a.runOnUiThread {
            a.setBarsHidden(on)
            call.resolve(JSObject().put("on", a.barsHidden))
        }
    }

    /** `{ on }`: whether the app is in full screen now. */
    @PluginMethod
    fun fullscreen(call: PluginCall) {
        call.resolve(JSObject().put("on", (activity as? MainActivity)?.barsHidden == true))
    }

    fun emitFullscreen(on: Boolean) {
        notifyListeners("fullscreen", JSObject().put("on", on))
    }

    /**
     * Composer dictation by our own speech engine (TASK-3255): native mic audio
     * streamed to the server STT socket the page names in `url`; `dictation`
     * events carry `{ state, text?, error? }` (see NativeDictation). Keeps
     * listening through pauses until dictateStop.
     */
    private var dictation: NativeDictation? = null

    @PluginMethod
    fun dictateStart(call: PluginCall) {
        val url = call.getString("url") ?: return call.reject("No url")
        val m = main ?: return call.reject("No activity")
        dictation?.stop()
        val request = ++dictationRequest
        whenMicAllowed(m) { allowed ->
            if (request != dictationRequest) return@whenMicAllowed
            if (allowed) dictation = NativeDictation(url) { notifyListeners("dictation", toJs(it)) }.also { it.start() }
            else notifyListeners("dictation", toJs(mapOf("state" to "error", "error" to "permission")))
        }
        call.resolve()
    }

    /** Count starts and stops, so one stopped while Android was asking doesn't open the mic afterwards. */
    @Volatile private var dictationRequest = 0
    @Volatile private var callMicRequest = 0

    /** [then], on the plugin thread: whether the mic is allowed. */
    private fun whenMicAllowed(m: MainActivity, handsFree: Boolean = false, then: (allowed: Boolean) -> Unit) {
        m.runOnUiThread {
            m.micPermission.ask(handsFree) { allowed -> bridge.execute { then(allowed) } }
        }
    }

    /** Drops native dictation so the web view can open the mic (a call is starting). */
    fun releaseNativeMic() {
        dictationRequest++
        dictation?.stop()
    }

    /** Ends dictation; with `cancel` the words heard so far are dropped. */
    @PluginMethod
    fun dictateStop(call: PluginCall) {
        val cancel = call.getBoolean("cancel", false) == true
        dictationRequest++
        if (cancel) dictation?.stop() else dictation?.finish()
        call.resolve()
    }

    /**
     * TASK-3383: the hands-free call's mic. The phone's own mic is read natively
     * (MicCapture, never call mode) and each 80 ms frame goes to the page as a
     * `callMic` event `{ pcm }`: base64 int16 mono at 24 kHz. Resolves
     * `{ ok }`, or `{ ok: false, error }` ("permission", "busy", or "cancelled":
     * stopped while Android was asking for the mic).
     */
    private var callMic: MicCapture? = null

    @PluginMethod
    fun callMicStart(call: PluginCall) {
        val m = main ?: return call.reject("No activity")
        val request = ++callMicRequest
        whenMicAllowed(m, handsFree = true) { allowed ->
            val current = request == callMicRequest
            if (allowed && current) openCallMic(call)
            else call.resolve(JSObject().put("ok", false).put("error", if (current) "permission" else "cancelled"))
        }
    }

    private fun openCallMic(call: PluginCall) {
        dictation?.stop()
        callMic?.stop()
        val mic = MicCapture("call-mic")
        val error = mic.start { frame, n ->
            notifyListeners("callMic", JSObject().put("pcm", Base64.encodeToString(frame, 0, n, Base64.NO_WRAP)))
        }
        if (error != null) return call.resolve(JSObject().put("ok", false).put("error", error))
        callMic = mic
        call.resolve(JSObject().put("ok", true))
    }

    @PluginMethod
    fun callMicStop(call: PluginCall) {
        callMicRequest++
        callMic?.stop()
        callMic = null
        call.resolve()
    }

    override fun handleOnDestroy() {
        dictationRequest++
        callMicRequest++
        callMic?.stop()
        callMic = null
        stopSoundWatch?.invoke()
        stopSoundWatch = null
        dictation?.stop()
        dictation = null
        // TASK-3461: the page that owned the call is going away with the plugin.
        if (CallController.isActive) CallController.end("plugin-destroy")
        super.handleOnDestroy()
    }

    private val main: MainActivity? get() = activity as? MainActivity

    // Sign-in pages leave the server; send them to the system browser instead.
    // TASK-3096: an uploaded file's link would load the bare file in place of
    // the app (no chrome, no way back), so the page shows it in its viewer.
    override fun shouldOverrideLoad(url: Uri): Boolean? {
        val m = main ?: return null
        if (isUploadLink(url, m.serverUri())) {
            notifyListeners("openResource", JSObject().put("url", url.toString()))
            return true
        }
        if (!SignIn.isSignInRedirect(url, m.serverUri())) return null
        m.signIn.start()
        return true
    }

    private fun isUploadLink(url: Uri, server: Uri): Boolean =
        url.host == server.host && (url.path ?: "").startsWith(UPLOADS_PATH)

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

    /** TASK-4703: looks for a newer build of this app and opens its download page in the browser. */
    @PluginMethod
    fun updateApp(call: PluginCall) {
        val m = main ?: return call.reject("Only the main app updates")
        Updater.check(m)
        call.resolve()
    }

    /** TASK-4262: `{ name, type?, url }` or `{ name, type?, data }` into the phone's Downloads. */
    @PluginMethod
    fun download(call: PluginCall) {
        val m = main ?: return call.reject("Only the main app downloads")
        val url = call.getString("url")
        val data = call.getString("data")
        val name = Downloads.safeName(call.getString("name"))
        val type = call.getString("type")
        val server = m.serverUri().toString()
        if (data == null && (url == null || !Downloads.sameServer(url, server))) {
            return call.reject("Not a file of this server")
        }
        fun say(text: String, length: Int = Toast.LENGTH_SHORT) = m.runOnUiThread { Toast.makeText(m, text, length).show() }
        if (!Downloads.allowed(m)) {
            say("Allow storage for BawtHub in the prompt or in Settings, then tap Download again.", Toast.LENGTH_LONG)
            return call.resolve()
        }
        if (data == null) say("Downloading $name…")
        thread(name = "bawthub-download") {
            try {
                val noticed = if (data != null) Downloads.save(context, Base64.decode(data, Base64.DEFAULT).inputStream(), name, type)
                else Downloads.fetch(context, url!!, server, name, type)
                if (data != null || !noticed) say("Saved to Downloads")
                call.resolve()
            } catch (e: Exception) {
                call.reject(e.message ?: "Could not save the file", e)
            }
        }
    }

    @PluginMethod
    fun startCall(call: PluginCall) {
        val label = call.getString("label")?.takeIf { it.isNotBlank() } ?: "BawtHub"
        try {
            call.resolve(JSObject().put("started", CallController.start(
                context, label,
                handsFree = call.getBoolean("handsFree", false) == true,
                onEarpiece = call.getString("route") == "earpiece",
            )))
        } catch (e: Exception) {
            call.reject(e.message ?: "Could not register the call", e)
        }
    }

    @PluginMethod
    fun endCall(call: PluginCall) {
        CallController.end()
        call.resolve()
    }

    /** TASK-3049: `{ status: "Listening" | "Talking" | "Muted", muted, label? }` for the ongoing-call notification; `label` is the bot now on the call. */
    @PluginMethod
    fun callStatus(call: PluginCall) {
        val status = call.getString("status")?.takeIf { it.isNotBlank() }?.take(40) ?: "Listening"
        val bot = call.getString("label")?.takeIf { it.isNotBlank() }
        CallService.update(context, status, call.getBoolean("muted", false) == true, bot)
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
        m.runOnUiThread {
            m.announceServer()
            m.recreate()
        }
    }

    /**
     * TASK-3057: the general app's setup page sets its server address, then
     * reloads onto it. A site that isn't BawtHub is refused with the code
     * `notBawtHub`, unless `force` says the person wants it anyway.
     */
    @PluginMethod
    fun enterServer(call: PluginCall) {
        val m = main ?: return call.reject("Only the main app sets its server")
        val address = call.getString("address") ?: return call.reject("address required")
        val origin = Servers.origin(address)?.takeIf { Servers.general(context) }
            ?: return call.reject("Enter the https address you open BawtHub at")
        thread(name = "bawthub-enter-server") {
            if (call.getBoolean("force") != true && !Servers.mayBeBawtHub(origin)) {
                return@thread call.reject(
                    "This site doesn't look like BawtHub. Check the address. Tap Connect again only if you want the app to open this site every time.",
                    "notBawtHub",
                )
            }
            Servers.enter(context, origin)
            call.resolve()
            m.runOnUiThread { m.recreate() }
        }
    }

    /**
     * For the bundled page: whether this is the general app (it asks for its
     * server), the address it has, and why a sign-in just ended without one.
     */
    @PluginMethod
    fun setupInfo(call: PluginCall) {
        call.resolve(
            JSObject().put("general", Servers.general(context)).put("current", Servers.current(context).url)
                .put("signIn", main?.signIn?.problem),
        )
    }

    /** Returns and clears an OS entry action that arrived before the web app loaded. */
    @PluginMethod
    fun takePendingAction(call: PluginCall) {
        val fresh = android.os.SystemClock.elapsedRealtime() <= pendingUntil
        val action = pendingAction?.takeIf { fresh }
        val bot = pendingBot?.takeIf { fresh }
        val url = pendingUrl?.takeIf { fresh }
        pendingAction = null
        pendingBot = null
        pendingUrl = null
        call.resolve(JSObject().put("action", action).put("bot", bot).put("url", url))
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
