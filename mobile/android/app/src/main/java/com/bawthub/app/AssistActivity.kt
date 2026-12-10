package com.bawthub.app

import android.Manifest
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.Color
import android.graphics.drawable.GradientDrawable
import android.media.AudioAttributes
import android.media.AudioFocusRequest
import android.media.AudioManager
import android.os.Build
import android.os.Bundle
import android.view.Gravity
import android.view.WindowManager
import androidx.core.app.ActivityCompat
import androidx.core.content.ContextCompat
import com.getcapacitor.BridgeActivity

/**
 * The phone's assistant button (long-press side key, once BawtHub is the
 * default digital assistant): a small sheet over whatever is on screen, not
 * the full app. Android's speech recognizer hears the question right away
 * (AssistSpeech); the web app's `/assist` page, loaded in this see-through
 * window, sends the text to the assistant bot, plays the reply in the bot's
 * voice with the call sounds, then closes the sheet. "Keep talking" hands
 * over to a full call in the main app.
 *
 * Other apps' music pauses while the sheet is open and resumes when it closes.
 */
class AssistActivity : BridgeActivity() {
    companion object {
        /** The open sheet, for the plugin's assist methods. */
        @Volatile var current: AssistActivity? = null
        /** Capacitor appends this to the server URL as is, so it needs its slash. */
        private const val START_PATH = "/assist"
        /** The bar before the page measures itself, and its smallest size. */
        private const val START_HEIGHT_DP = 150
        private const val MIN_HEIGHT_DP = 96
    }

    lateinit var speech: AssistSpeech
        private set

    private var focus: AudioFocusRequest? = null

    override fun onCreate(savedInstanceState: Bundle?) {
        current = this
        // Patient like composer dictation: rides through pauses and ends after
        // 2.5 s of quiet once words were heard (or 8 s with none), or on a tap.
        speech = AssistSpeech(
            this,
            onLevel = { ShellPlugin.emitAssistLevel(this, it) },
            continuous = true,
            endSilenceMs = 2_500L,
            noWordsLimitMs = 8_000L,
        ) { state -> ShellPlugin.emitAssist(this, state) }
        // Same server as the main app, opening at /assist.
        config = Servers.config(this, "assist", START_PATH)
        registerPlugin(ShellPlugin::class.java)
        super.onCreate(savedInstanceState)
        shapeAsSheet()
        bridge.webView.webChromeClient = MicChromeClient(bridge)
        bridge.webView.settings.mediaPlaybackRequiresUserGesture = false
        holdFocus()
        if (ContextCompat.checkSelfPermission(this, Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED) {
            speech.start()
        } else {
            ActivityCompat.requestPermissions(this, arrayOf(Manifest.permission.RECORD_AUDIO), 2952)
        }
    }

    override fun onRequestPermissionsResult(requestCode: Int, permissions: Array<out String>, grantResults: IntArray) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults)
        if (requestCode != 2952) return
        if (grantResults.firstOrNull() == PackageManager.PERMISSION_GRANTED) speech.start()
        else ShellPlugin.emitAssist(this, mapOf("state" to "error", "error" to "permission"))
    }

    /** The assistant button again while the sheet is open: ask again. */
    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        if (::speech.isInitialized && bridge != null) speech.start()
    }

    /** Continue as a full call with the assistant bot in the main app. */
    fun continueAsCall() {
        startActivity(
            Intent(this, MainActivity::class.java)
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP)
                .putExtra(MainActivity.EXTRA_ACTION, "assist"),
        )
        finish()
    }

    override fun onPause() {
        super.onPause()
        // Covered or dismissed (home, another app): don't keep listening.
        if (isFinishing) speech.stop()
    }

    override fun onDestroy() {
        speech.stop()
        releaseFocus()
        if (current === this) current = null
        super.onDestroy()
    }

    /**
     * The page's wanted height in CSS px (dp): the sheet is a compact bar that
     * grows with the reply, up to 60% of the screen (the page scrolls past that).
     */
    fun resizeSheet(cssHeight: Int) {
        val dp = resources.displayMetrics.density
        val max = (resources.displayMetrics.heightPixels * 0.6).toInt()
        val px = (cssHeight * dp).toInt().coerceIn((MIN_HEIGHT_DP * dp).toInt(), max)
        if (window.attributes.height != px) window.setLayout(WindowManager.LayoutParams.MATCH_PARENT, px)
    }

    /**
     * A compact bottom bar with rounded top corners, lightly dimming what's
     * behind so the app stays visible; a tap above it closes it. The page
     * sizes it (resizeSheet). BridgeActivity applies an opaque full-screen
     * theme, so the window is reshaped here.
     */
    private fun shapeAsSheet() {
        val dp = resources.displayMetrics.density
        window.setLayout(WindowManager.LayoutParams.MATCH_PARENT, (START_HEIGHT_DP * dp).toInt())
        window.setGravity(Gravity.BOTTOM)
        window.addFlags(WindowManager.LayoutParams.FLAG_DIM_BEHIND)
        window.setDimAmount(0.12f)
        setFinishOnTouchOutside(true)
        val radius = 28 * dp
        // Frosted glass where the phone can blur what's behind (Android 12+,
        // when the system allows it); a near-solid navy sheet otherwise.
        val blur = Build.VERSION.SDK_INT >= Build.VERSION_CODES.S &&
            getSystemService(WindowManager::class.java)?.isCrossWindowBlurEnabled == true
        if (blur) window.setBackgroundBlurRadius((36 * dp).toInt())
        window.setBackgroundDrawable(
            GradientDrawable().apply {
                setColor(if (blur) Color.argb(120, 10, 15, 30) else Color.argb(215, 15, 23, 42))
                cornerRadii = floatArrayOf(radius, radius, radius, radius, 0f, 0f, 0f, 0f)
            },
        )
        window.decorView.clipToOutline = true
        bridge.webView.setBackgroundColor(Color.TRANSPARENT)
    }

    private fun holdFocus() {
        val audio = getSystemService(Context.AUDIO_SERVICE) as AudioManager
        val request = AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN_TRANSIENT)
            .setAudioAttributes(
                AudioAttributes.Builder()
                    .setUsage(AudioAttributes.USAGE_ASSISTANT)
                    .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
                    .build(),
            )
            .setOnAudioFocusChangeListener { }
            .build()
        if (audio.requestAudioFocus(request) == AudioManager.AUDIOFOCUS_REQUEST_GRANTED) focus = request
    }

    private fun releaseFocus() {
        val audio = getSystemService(Context.AUDIO_SERVICE) as AudioManager
        focus?.let { audio.abandonAudioFocusRequest(it) }
        focus = null
    }
}
