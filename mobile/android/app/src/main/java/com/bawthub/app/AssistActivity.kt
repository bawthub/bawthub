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
import android.os.Bundle
import android.view.Gravity
import android.view.WindowManager
import androidx.core.app.ActivityCompat
import androidx.core.content.ContextCompat
import com.getcapacitor.BridgeActivity
import com.getcapacitor.CapConfig
import org.json.JSONObject
import java.io.File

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
        private const val START_PATH = "assist"
    }

    lateinit var speech: AssistSpeech
        private set

    private var focus: AudioFocusRequest? = null

    override fun onCreate(savedInstanceState: Bundle?) {
        current = this
        speech = AssistSpeech(this) { state -> ShellPlugin.emitAssist(this, state) }
        config = assistConfig()
        registerPlugin(ShellPlugin::class.java)
        super.onCreate(savedInstanceState)
        shapeAsSheet()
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
     * A bottom sheet with rounded top corners over the dimmed screen; a tap
     * above it closes it. BridgeActivity applies an opaque full-screen theme,
     * so the window is reshaped here.
     */
    private fun shapeAsSheet() {
        val dp = resources.displayMetrics.density
        val screen = resources.displayMetrics.heightPixels
        val height = minOf((380 * dp).toInt(), (screen * 0.6).toInt())
        window.setLayout(WindowManager.LayoutParams.MATCH_PARENT, height)
        window.setGravity(Gravity.BOTTOM)
        window.addFlags(WindowManager.LayoutParams.FLAG_DIM_BEHIND)
        window.setDimAmount(0.35f)
        setFinishOnTouchOutside(true)
        val radius = 24 * dp
        window.setBackgroundDrawable(
            GradientDrawable().apply {
                setColor(ContextCompat.getColor(this@AssistActivity, R.color.systemBars))
                cornerRadii = floatArrayOf(radius, radius, radius, radius, 0f, 0f, 0f, 0f)
            },
        )
        window.decorView.clipToOutline = true
        bridge.webView.setBackgroundColor(Color.TRANSPARENT)
    }

    /** Same config as the main app, opening at `/assist`. */
    private fun assistConfig(): CapConfig {
        val json = JSONObject(assets.open("capacitor.config.json").bufferedReader().use { it.readText() })
        val server = json.optJSONObject("server") ?: JSONObject().also { json.put("server", it) }
        server.put("appStartPath", START_PATH)
        // loadFromFile takes a directory holding capacitor.config.json.
        val dir = File(cacheDir, "assist-config").apply { mkdirs() }
        File(dir, "capacitor.config.json").writeText(json.toString())
        return CapConfig.loadFromFile(this, dir.absolutePath)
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
