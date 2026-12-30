package com.bawthub.app

import android.app.Activity
import android.app.KeyguardManager
import android.os.Build
import android.os.Bundle
import android.os.PowerManager
import android.view.View
import android.view.WindowManager
import android.widget.ImageView
import android.widget.TextView

/**
 * TASK-4242: a bot's call on a locked phone, over the lock screen: its picture and
 * name, Decline and Answer. Android opens it from RingService's notification when
 * the phone isn't in use; in use, it shows the notification's banner instead.
 * RingService closes it when the ring ends. Not exported.
 */
class RingActivity : Activity() {
    private lateinit var keyguard: KeyguardManager

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        keyguard = getSystemService(KeyguardManager::class.java)
        val ring = RingService.opened(this) ?: return finish()
        overLockScreen()
        title = getString(R.string.ring_from, ring.name)
        setContentView(R.layout.activity_ring)
        findViewById<TextView>(R.id.ring_name).text = ring.name
        RingService.picture?.let { findViewById<ImageView>(R.id.ring_picture).setImageIcon(it.toIcon(this)) }
        findViewById<View>(R.id.ring_decline).setOnClickListener { RingService.decline(ring.id) }
        findViewById<View>(R.id.ring_answer).setOnClickListener { answer(ring) }
    }

    /** The app is private, so a locked phone asks to unlock first; the call waits for that. */
    private fun answer(ring: RingService.Ring) {
        if (!keyguard.isKeyguardLocked) return RingService.answer(this, ring.id)
        RingService.waitForUnlock(ring.id)
        keyguard.requestDismissKeyguard(this, object : KeyguardManager.KeyguardDismissCallback() {
            override fun onDismissSucceeded() = RingService.answer(this@RingActivity, ring.id)
        })
    }

    /** Unlocked, then left while it still rings: back to the banner, so the call stays in reach. */
    override fun onStop() {
        super.onStop()
        val inUse = getSystemService(PowerManager::class.java).isInteractive && !keyguard.isKeyguardLocked
        if (inUse && !isChangingConfigurations) RingService.left(this)
    }

    override fun onDestroy() {
        RingService.closed(this)
        super.onDestroy()
    }

    @Suppress("DEPRECATION") // Android 8.0 has only the flags.
    private fun overLockScreen() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O_MR1) {
            setShowWhenLocked(true)
            setTurnScreenOn(true)
        } else {
            window.addFlags(WindowManager.LayoutParams.FLAG_SHOW_WHEN_LOCKED or WindowManager.LayoutParams.FLAG_TURN_SCREEN_ON)
        }
    }
}
