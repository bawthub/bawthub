package com.bawthub.app

import android.Manifest
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.os.Bundle
import androidx.core.app.ActivityCompat
import androidx.core.content.ContextCompat
import androidx.core.graphics.Insets
import androidx.core.view.ViewCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import com.getcapacitor.BridgeActivity

class MainActivity : BridgeActivity() {
    companion object {
        const val EXTRA_ACTION = "com.bawthub.app.ACTION"
    }

    /** Browser sign-in; registered in onCreate, as activity-result launchers must be. */
    lateinit var signIn: SignIn
        private set

    fun serverUri(): Uri = Uri.parse(bridge.serverUrl ?: bridge.appUrl)

    override fun onCreate(savedInstanceState: Bundle?) {
        registerPlugin(ShellPlugin::class.java)
        super.onCreate(savedInstanceState)
        signIn = SignIn(this, ::serverUri) { bridge.webView.loadUrl(serverUri().toString()) }
        // Spoken replies start on their own, without a tap first.
        bridge.webView.settings.mediaPlaybackRequiresUserGesture = false
        keepWebViewClearOfSystemBars()
        requestCallPermissions()
        handleAction(intent)
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        handleAction(intent)
    }

    private fun handleAction(intent: Intent?) {
        if (Share.receive(this, intent)) {
            // Handled once: a later recreate shouldn't share the same thing again.
            setIntent(Intent(this, MainActivity::class.java))
            return
        }
        val action = intent?.getStringExtra(EXTRA_ACTION) ?: return
        intent.removeExtra(EXTRA_ACTION)
        ShellPlugin.deliverAction(action)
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
