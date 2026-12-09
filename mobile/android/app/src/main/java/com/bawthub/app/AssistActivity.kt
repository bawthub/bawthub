package com.bawthub.app

import android.app.Activity
import android.content.Intent
import android.os.Bundle

/**
 * Entry point for the phone's assistant button (long-press home or side key)
 * once BawtHub is picked as the default digital assistant. Opens the app and
 * asks the web app to start a voice call.
 */
class AssistActivity : Activity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        startActivity(
            Intent(this, MainActivity::class.java)
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP)
                .putExtra(MainActivity.EXTRA_ACTION, "assist"),
        )
        finish()
    }
}
