package com.bawthub.app

import android.Manifest
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.os.Bundle
import androidx.core.app.ActivityCompat
import androidx.core.content.ContextCompat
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
