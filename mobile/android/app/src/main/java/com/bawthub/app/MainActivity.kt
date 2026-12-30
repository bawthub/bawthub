package com.bawthub.app

import android.Manifest
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.widget.Toast
import androidx.activity.OnBackPressedCallback
import androidx.core.app.ActivityCompat
import androidx.core.content.ContextCompat
import androidx.core.graphics.Insets
import androidx.core.view.ViewCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.WindowInsetsControllerCompat
import androidx.webkit.WebSettingsCompat
import androidx.webkit.WebViewFeature
import com.getcapacitor.BridgeActivity
import org.json.JSONObject

class MainActivity : BridgeActivity() {
    companion object {
        /** The web app's assistant bot setting (Settings › Phone app), in its storage. */
        private const val ASSISTANT_BOT_KEY = "bawthub.shell.assistantBot"
        /** The app icon's "Switch server" shortcut. */
        const val ACTION_SWITCH_SERVER = "com.bawthub.app.SWITCH_SERVER"
        /** The app icon's "Update app" shortcut. */
        const val ACTION_UPDATE_APP = "com.bawthub.app.UPDATE_APP"

        /**
         * The assistant sheet's Call button: the main app starts a call with
         * [bot] once it is on screen. Held here, never in the intent, which
         * any app on the phone can send to this exported activity.
         */
        fun continueAsCall(from: Context, bot: String?) {
            callFromSheet = { ShellPlugin.deliverAction("assist", bot) }
            from.startActivity(
                Intent(from, MainActivity::class.java)
                    .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP),
            )
        }

        private var callFromSheet: (() -> Unit)? = null

        /** A tapped notification: opens [url] on [server]. Held here for the same reason. */
        fun openFromNotification(from: Context, server: String, url: String) {
            MessageNotification.opening(url)
            open(from, Tapped(server) { ShellPlugin.deliverAction("open", url = url) })
        }

        /** An answered ring (RingService): starts a call with [bot] on [server]. */
        fun answerRing(from: Context, server: String, bot: String) {
            MessageNotification.opening("/chat/$bot")
            open(from, Tapped(server) { ShellPlugin.deliverAction("assist", bot, ttlMs = ShellPlugin.ANSWER_TTL_MS) })
        }

        private fun open(from: Context, tap: Tapped) {
            tapped = tap
            from.startActivity(
                Intent(from, MainActivity::class.java)
                    .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP),
            )
        }

        /** What a notification asked for, once the app is on its [server]. */
        private class Tapped(val server: String, val deliver: () -> Unit)

        private var tapped: Tapped? = null
    }

    /** Moves to the tapped notification's server; false when the app is there already (or no longer offers it). */
    private fun switchForNotification(): Boolean {
        val server = tapped?.server ?: return false
        if (server == Servers.current(this).url) return false
        if (!Servers.choose(this, server)) {
            tapped = null
            return false
        }
        announceServer()
        return true
    }

    /** Browser sign-in; registered in onCreate, as activity-result launchers must be. */
    lateinit var signIn: SignIn
        private set

    fun serverUri(): Uri = Uri.parse(bridge.serverUrl ?: bridge.appUrl)

    override fun onCreate(savedInstanceState: Bundle?) {
        if (intent?.action == ACTION_SWITCH_SERVER) {
            if (Servers.chooseNext(this)) announceServer()
            intent = Intent(this, MainActivity::class.java)
        }
        switchForNotification()
        config = Servers.config(this, "main")
        Servers.refreshSwitchShortcut(this)
        registerPlugin(ShellPlugin::class.java)
        bridgeBuilder.addWebViewListener(ShellPlugin.hangUpWithPage)
        super.onCreate(savedInstanceState)
        // After super: Capacitor's bridge sets its own (config) debugging flag there.
        DeepLink.applyDebugging(this)
        signIn = SignIn(this, ::serverUri, ::openSignedIn) { bridge.webView.loadUrl(bridge.errorUrl) }
        // Mic for calls on RECORD_AUDIO alone (no MODIFY_AUDIO_SETTINGS: Telecom routes).
        bridge.webView.webChromeClient = MicChromeClient(bridge)
        // Spoken replies start on their own, without a tap first.
        bridge.webView.settings.mediaPlaybackRequiresUserGesture = false
        // Long-press an image: copy, save or share it (WebView has no menu of its own).
        ImageActions.attach(this, bridge.webView)
        // Passkeys: WebView ships with WebAuthn off. In app mode Credential Manager
        // checks the site's /.well-known/assetlinks.json (get_login_creds) for this app.
        if (WebViewFeature.isFeatureSupported(WebViewFeature.WEB_AUTHENTICATION)) {
            WebSettingsCompat.setWebAuthenticationSupport(
                bridge.webView.settings, WebSettingsCompat.WEB_AUTHENTICATION_SUPPORT_FOR_APP)
        }
        // The app's navy, not WebView's default white, until the page first paints.
        bridge.webView.setBackgroundColor(ContextCompat.getColor(this, R.color.systemBars))
        keepWebViewClearOfSystemBars()
        onBackPressedDispatcher.addCallback(this, object : OnBackPressedCallback(true) {
            override fun handleOnBackPressed() = goBack()
        })
        requestCallPermissions()
        if (handleUpdate(intent)) setIntent(Intent(this, MainActivity::class.java))
        else if (!openLink(intent)) handleAction(intent)
    }

    /** True (and the page loading) when [intent] is a bawthub://open link (DeepLink). */
    private fun openLink(intent: Intent?): Boolean {
        val url = DeepLink.target(intent, serverUri()) ?: return false
        setIntent(Intent(this, MainActivity::class.java))
        MessageNotification.opening(Uri.parse(url).path.orEmpty())
        bridge.webView.loadUrl(url)
        return true
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        if (handleUpdate(intent)) return
        if (intent.action == ACTION_SWITCH_SERVER) {
            if (Servers.chooseNext(this)) {
                announceServer()
                recreate()
            }
            return
        }
        // The new page takes the notification's link once the activity is rebuilt.
        if (switchForNotification()) return recreate()
        if (!openLink(intent)) handleAction(intent)
    }

    // Spoken replies start only while the app is on screen (PlaybackLock):
    // covered by the assistant sheet, another app or the home screen, it stays quiet.
    override fun onResume() {
        super.onResume()
        DeepLink.applyDebugging(this)
        PlaybackLock.mainVisible = true
        // Not at once: a tapped notification is still moving the page to its own chat.
        MessageNotification.clearSeenIn(this, 1_500L)
        PerfLog.foreground(this)
        syncAssistantBot()
    }

    override fun onPause() {
        syncAssistantBot()
        PlaybackLock.mainVisible = false
        PerfLog.background()
        super.onPause()
    }

    /** True (and the update started) when [intent] is the "Update app" shortcut. */
    private fun handleUpdate(intent: Intent?): Boolean {
        if (intent?.action != ACTION_UPDATE_APP) return false
        Updater.check(this)
        return true
    }

    /**
     * Opens the current server's sign-in: a sign-in proxy redirects the page,
     * which starts the browser sign-in (ShellPlugin.shouldOverrideLoad), and
     * BawtHub's own sign-in is the page itself.
     */
    fun openSignIn() = bridge.webView.loadUrl(serverUri().toString())

    /** Opens the server once signed in, in place of the bundled page, so Back doesn't return to it. */
    private fun openSignedIn() {
        val web = bridge.webView
        val url = serverUri().toString()
        if (web.url == bridge.errorUrl) web.evaluateJavascript("location.replace(${JSONObject.quote(url)})", null)
        else web.loadUrl(url)
    }

    fun announceServer() {
        val s = Servers.current(this)
        Toast.makeText(this, "Opening ${s.name} (${Uri.parse(s.url).host})", Toast.LENGTH_SHORT).show()
    }

    private fun handleAction(intent: Intent?) {
        if (Share.receive(this, intent)) {
            // Handled once: a later recreate shouldn't share the same thing again.
            setIntent(Intent(this, MainActivity::class.java))
            return
        }
        tapped?.let {
            tapped = null
            it.deliver()
            return
        }
        val call = callFromSheet ?: return
        callFromSheet = null
        call()
    }

    /**
     * Keeps the native assistant sheet's bot in step with the app's setting:
     * a bot picked in the sheet is written to the app's storage, otherwise
     * the app's setting is copied for the sheet. Only once the page is on
     * this app's server (not before it loads).
     */
    private fun syncAssistantBot() {
        val web = bridge?.webView ?: return
        val origin = serverUri().let { "${it.scheme}://${it.authority}" }
        val picked = AssistPrefs.unsynced(this)
        val key = JSONObject.quote(ASSISTANT_BOT_KEY)
        val write = if (picked != null) "localStorage.setItem($key, ${JSONObject.quote(picked)});" else ""
        val js = "(function(){try{if(location.origin!==${JSONObject.quote(origin)})return null;$write" +
            "return {v:localStorage.getItem($key)};}catch(e){return null}})()"
        web.evaluateJavascript(js) { result ->
            val read = try { JSONObject(result) } catch (_: Exception) { return@evaluateJavascript }
            if (picked != null) AssistPrefs.synced(this)
            else AssistPrefs.mirror(this, read.optString("v").takeIf { !read.isNull("v") && it.isNotEmpty() })
        }
    }

    /**
     * TASK-3096: Back never closes the app. The page closes what's open on top
     * first (window.__bawthubBack, e.g. the image viewer), then the web view
     * goes back a page, and at its first page the app goes to the background
     * as Home would, still running.
     */
    private fun goBack() {
        val web = bridge?.webView
        if (web == null) {
            moveTaskToBack(true)
            return
        }
        val js = "(function(){try{return !!(window.__bawthubBack&&window.__bawthubBack())}catch(e){return false}})()"
        web.evaluateJavascript(js) { handled ->
            if (handled == "true") return@evaluateJavascript
            if (web.canGoBack()) web.goBack() else moveTaskToBack(true)
        }
    }

    /**
     * Android 15+ draws apps edge to edge with no opt-out, and the web app
     * (viewport-fit=cover) doesn't pad for the status bar, so its top nav sat
     * under the clock. Pad the window by the system bars instead: navy bars (the web app's theme-color)
     * with light icons above and below the page, the same on every web release.
     * Capacitor's SystemBars insets handling is disabled in capacitor.config.ts
     * so this is the only listener. Mirrors its "native" mode, minus the
     * viewport-fit=cover passthrough.
     */
    private fun keepWebViewClearOfSystemBars() {
        val decor = window.decorView
        decor.setBackgroundColor(ContextCompat.getColor(this, R.color.systemBars))
        WindowCompat.getInsetsController(window, decor).apply {
            isAppearanceLightStatusBars = false
            isAppearanceLightNavigationBars = false
        }
        val bars = WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout()
        ViewCompat.setOnApplyWindowInsetsListener(decor) { v, insets ->
            val sys = insets.getInsets(bars)
            val keyboard = insets.isVisible(WindowInsetsCompat.Type.ime())
            val bottom = if (keyboard) insets.getInsets(WindowInsetsCompat.Type.ime()).bottom else sys.bottom
            v.setPadding(sys.left, sys.top, sys.right, bottom)
            // Zero rather than consume, so the page's safe-area values stay current (0)
            // without double padding (chromium 461332423).
            WindowInsetsCompat.Builder(insets).setInsets(bars, Insets.NONE).build()
        }
        ViewCompat.requestApplyInsets(decor)
    }

    /** TASK-3463: full screen from the profile menu (status and navigation bars hidden). */
    var barsHidden = false
        private set

    fun setBarsHidden(on: Boolean) {
        val changed = barsHidden != on
        barsHidden = on
        applyBarsHidden()
        if (changed) ShellPlugin.instance?.emitFullscreen(on)
    }

    private fun applyBarsHidden() {
        WindowCompat.getInsetsController(window, window.decorView).apply {
            if (barsHidden) {
                systemBarsBehavior = WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
                hide(WindowInsetsCompat.Type.systemBars())
            } else {
                show(WindowInsetsCompat.Type.systemBars())
            }
        }
    }

    // Coming back from another app, the assistant sheet or a dialog can bring
    // the bars back; full screen stays on until the user turns it off.
    override fun onWindowFocusChanged(hasFocus: Boolean) {
        super.onWindowFocusChanged(hasFocus)
        if (hasFocus && barsHidden) applyBarsHidden()
    }

    /** Bluetooth (call routing to cars and headsets) and notifications (the ongoing-call notice). */
    private fun requestCallPermissions() {
        val wanted = buildList {
            add(Manifest.permission.RECORD_AUDIO)
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) add(Manifest.permission.BLUETOOTH_CONNECT)
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) add(Manifest.permission.POST_NOTIFICATIONS)
        }.filter { ContextCompat.checkSelfPermission(this, it) != PackageManager.PERMISSION_GRANTED }
        if (wanted.isNotEmpty()) ActivityCompat.requestPermissions(this, wanted.toTypedArray(), 2951)
    }
}
