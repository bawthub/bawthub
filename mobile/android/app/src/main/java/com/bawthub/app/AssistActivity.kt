package com.bawthub.app

import android.Manifest
import android.animation.ValueAnimator
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.graphics.RectF
import android.graphics.drawable.GradientDrawable
import android.media.AudioAttributes
import android.media.AudioFocusRequest
import android.media.AudioManager
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.text.TextUtils
import android.util.TypedValue
import android.view.Gravity
import android.view.View
import android.view.WindowManager
import android.view.animation.LinearInterpolator
import android.widget.ImageButton
import android.widget.LinearLayout
import android.widget.PopupMenu
import android.widget.ScrollView
import android.widget.TextView
import androidx.appcompat.app.AppCompatActivity
import androidx.core.app.ActivityCompat
import androidx.core.content.ContextCompat
import java.util.UUID
import java.util.concurrent.Executors
import java.util.concurrent.Future

/**
 * The phone's assistant button (long-press side key, once BawtHub is the
 * default digital assistant): a small native sheet over whatever is on
 * screen. Android's speech recognizer hears the question (AssistSpeech), the
 * question goes to the assistant bot as an ordinary chat message, and the
 * reply streams in as text and in the bot's voice, then the sheet closes.
 *
 * No web view: plain HTTP to the same endpoints the web app uses, signed in
 * with the main app's cookies (AssistClient). Nothing runs once it closes.
 * The phone button continues as a full call in the main app.
 *
 * Other apps' music pauses while the sheet is open and resumes when it closes.
 */
class AssistActivity : AppCompatActivity() {
    companion object {
        /** The open sheet, for the playback lock. */
        @Volatile var current: AssistActivity? = null
        private const val PERMISSION_REQUEST = 2952
        /** A reply that hasn't finished this long after its turn could start isn't coming here. */
        private const val REPLY_TIMEOUT_MS = 180_000L
        /** After a reply that asks a question: no words (not even a partial) this long closes the sheet. */
        private const val FOLLOW_UP_MS = 8_000L
        private const val ACCENT = 0xFF818CF8.toInt()
    }

    private enum class Phase { LISTENING, SENDING, THINKING, SPEAKING, DONE, ERROR }

    private val main = Handler(Looper.getMainLooper())
    private val io = Executors.newCachedThreadPool()
    private lateinit var client: AssistClient
    private lateinit var speech: AssistSpeech
    private var focus: AudioFocusRequest? = null

    /** Who's signed in and the bots, loaded once while you speak. */
    private var setup: Future<Setup>? = null
    private data class Setup(val user: String?, val bots: List<AssistClient.Bot>, val lastChat: String?, val error: String?)

    private var bot: AssistClient.Bot? = null
    private var phase = Phase.LISTENING
    private var question = ""
    private val reply = StringBuilder()
    private var voice: AssistVoice? = null
    private var spoke = false
    /** The reply's text is all in (it may still be speaking). */
    private var replyComplete = false
    /** You stopped the voice, picked a bot or scrolled the reply: it stays open after. */
    private var held = false
    /** This question's requests; a new question or closing cancels them. */
    private var calls = mutableListOf<AssistClient.Cancel>()
    private var generation = 0

    private lateinit var orb: OrbView
    private lateinit var nameView: TextView
    private lateinit var statusView: TextView
    private lateinit var questionView: TextView
    private lateinit var replyView: TextView
    private lateinit var replyScroll: ScrollView
    private lateinit var micButton: ImageButton

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        current = this
        client = AssistClient(this)
        // One recognizer pass: the question is sent on its first final result,
        // with no extra listening window after it (TASK-2984 timing).
        speech = AssistSpeech(
            this,
            onLevel = { level -> if (phase == Phase.LISTENING) orb.level = level },
        ) { state -> main.post { onSpeech(state) } }
        buildViews()
        shapeAsSheet()
        holdFocus()
        loadSetup()
        if (ContextCompat.checkSelfPermission(this, Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED) {
            listen()
        } else {
            ActivityCompat.requestPermissions(this, arrayOf(Manifest.permission.RECORD_AUDIO), PERMISSION_REQUEST)
        }
    }

    override fun onRequestPermissionsResult(requestCode: Int, permissions: Array<out String>, grantResults: IntArray) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults)
        if (requestCode != PERMISSION_REQUEST) return
        if (grantResults.firstOrNull() == PackageManager.PERMISSION_GRANTED) listen()
        else fail("BawtHub needs the microphone. Allow it in Android settings.")
    }

    /** The assistant button again while the sheet is open: ask again. */
    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        askAgain()
    }

    override fun onStop() {
        super.onStop()
        // Covered or dismissed (home, another app): the sheet is done.
        if (!isChangingConfigurations) finish()
    }

    override fun onDestroy() {
        endQuestion()
        speech.stop()
        orb.mode = OrbView.Mode.IDLE
        io.shutdownNow()
        releaseFocus()
        main.removeCallbacksAndMessages(null)
        if (current === this) current = null
        super.onDestroy()
    }

    /** The playback lock went elsewhere (a call, Stop in the app): go quiet. */
    fun onPlaybackRevoked() {
        main.post {
            voice?.stop()
            voice = null
        }
    }

    // ── Flow ────────────────────────────────────────────────────────────

    private fun listen(followUp: Boolean = false) {
        phase = Phase.LISTENING
        this.followUp = followUp
        question = ""
        reply.setLength(0)
        spoke = false
        if (followUp) {
            questionView.text = ""
            questionView.visibility = View.GONE
        }
        render()
        speech.start()
        if (followUp) {
            // Continued conversation: nothing said in the window closes the sheet.
            val gen = generation
            main.postDelayed({
                if (gen == generation && phase == Phase.LISTENING && this.followUp && questionView.text.isNullOrBlank()) {
                    speech.stop()
                    finish()
                }
            }, FOLLOW_UP_MS)
        }
    }

    /** The mic reopens for a follow-up after a reply, like a continued conversation. */
    private var followUp = false

    private fun askAgain() {
        endQuestion()
        listen()
    }

    /** Cancels this question's requests and voice. */
    private fun endQuestion() {
        generation++
        calls.forEach { it.cancel() }
        calls.clear()
        voice?.stop()
        voice = null
        replyComplete = false
        PlaybackLock.release(PlaybackLock.ASSIST)
    }

    private fun onSpeech(state: Map<String, Any?>) {
        if (phase != Phase.LISTENING) return
        val text = (state["text"] as? String)?.trim().orEmpty()
        when (state["state"]) {
            "listening" -> {
                questionView.text = text
                questionView.visibility = if (text.isEmpty()) View.GONE else View.VISIBLE
                sizeToContent()
            }
            "final" -> if (text.isNotEmpty()) send(text) else if (followUp) finish() else fail("Didn't catch that.")
            "error" -> if (followUp && state["error"] == "no-match") finish() else fail(
                when (state["error"]) {
                    "no-match" -> "Didn't catch that."
                    "no-recognizer" -> "This phone has no speech recognizer. Use the call button instead."
                    "permission" -> "BawtHub needs the microphone. Allow it in Android settings."
                    "busy" -> "The speech recognizer is busy. Try again."
                    else -> "Speech recognition failed. Try again."
                },
            )
        }
    }

    private fun send(text: String) {
        question = text
        phase = Phase.SENDING
        render()
        val gen = generation
        val messageId = UUID.randomUUID().toString()
        val post = AssistClient.Cancel()
        val follow = AssistClient.Cancel()
        calls += post
        calls += follow
        io.execute {
            val s = try { setup!!.get() } catch (e: Exception) { Setup(null, emptyList(), null, "Couldn't reach BawtHub.") }
            onMain(gen) {
                val target = bot ?: resolveBot(s)
                when {
                    s.error != null -> fail(s.error)
                    s.user == null -> signedOut()
                    target == null -> fail("No bots to ask. Add one in BawtHub.")
                    else -> {
                        phase = Phase.THINKING
                        render()
                        status("Thinking")
                        startVoice(target)
                        ask(gen, s.user, target, text, messageId, post, follow)
                    }
                }
            }
        }
    }

    /**
     * The question goes out and its reply streams back on the same request.
     * A bot mid-turn queues it instead: the reply then arrives on the app
     * event stream, which is opened alongside so the turn's start isn't missed.
     */
    private fun ask(gen: Int, user: String, target: AssistClient.Bot, text: String, messageId: String, post: AssistClient.Cancel, follow: AssistClient.Cancel) {
        var queued = false
        val early = StringBuilder()
        var ownStarted = false
        var ownEnded: String? = null
        io.execute {
            try {
                client.follow(target.slug, user, messageId, object : AssistClient.StreamListener {
                    override fun onOtherTool(tool: String?) = onMain(gen) {
                        if (queued && !ownStarted) status(busyLine(target.name, tool))
                    }
                    override fun onOwnStart() = onMain(gen) {
                        ownStarted = true
                        if (queued) status("Thinking")
                    }
                    override fun onOwnTool(name: String) = onMain(gen) {
                        if (queued) status("${target.name} is ${toolPhrase(name)}…")
                    }
                    override fun onOwnText(delta: String) = onMain(gen) {
                        if (queued) addReply(delta) else early.append(delta)
                    }
                    override fun onOwnEnd(status: String) = onMain(gen) {
                        ownEnded = status
                        if (queued) replyEnded(status)
                    }
                }, follow)
            } catch (_: Exception) {
                // Only a queued reply needs it; that case says so below.
                onMain(gen) { if (queued && ownEnded == null) fail("Lost the connection. The reply will be in ${target.name}'s chat.") }
            }
        }
        io.execute {
            try {
                client.send(target.slug, user, text, messageId, object : AssistClient.ReplyListener {
                    override fun onQueued() = onMain(gen) {
                        queued = true
                        status(busyLine(target.name, null))
                        if (early.isNotEmpty()) addReply(early.toString())
                        ownEnded?.let(::replyEnded)
                        armTimeout(gen, target.name)
                    }
                    override fun onText(delta: String) = onMain(gen) { addReply(delta) }
                    override fun onTool(name: String) = onMain(gen) { status("${target.name} is ${toolPhrase(name)}…") }
                }, post)
                onMain(gen) {
                    if (!queued) {
                        follow.cancel()
                        replyEnded("completed")
                    }
                }
            } catch (e: AssistClient.HttpError) {
                onMain(gen) { if (e.signedOut) signedOut() else fail(e.message ?: "The bot couldn't answer.") }
            } catch (e: Exception) {
                onMain(gen) { fail("Couldn't reach BawtHub.") }
            }
        }
    }

    private fun armTimeout(gen: Int, name: String) {
        main.postDelayed({
            if (gen == generation && phase == Phase.THINKING && reply.isEmpty()) {
                fail("No reply yet. It will be in $name's chat.")
            }
        }, REPLY_TIMEOUT_MS)
    }

    private fun startVoice(target: AssistClient.Bot) {
        val id = target.voice ?: return
        // A call holds the phone's speech; text only then.
        if (!PlaybackLock.acquire(PlaybackLock.ASSIST, null)) return
        voice = AssistVoice(this, client, id,
            onSpeaking = { on ->
                main.post {
                    if (on && phase == Phase.THINKING) {
                        spoke = true
                        phase = Phase.SPEAKING
                        render()
                    } else if (!on && replyComplete) finishReply()
                }
            },
            onError = { msg -> main.post { status(msg) } },
        )
    }

    private fun addReply(delta: String) {
        if (phase == Phase.ERROR) return
        reply.append(delta)
        replyView.text = reply.toString().trim()
        replyView.visibility = View.VISIBLE
        voice?.add(delta)
        if (phase == Phase.THINKING && voice == null) render()
        sizeToContent()
        replyScroll.post { replyScroll.fullScroll(View.FOCUS_DOWN) }
    }

    private fun replyEnded(status: String) {
        if (phase == Phase.ERROR || phase == Phase.DONE) return
        if (status != "completed" && reply.isEmpty()) return fail("The bot couldn't answer ($status).")
        if (reply.isEmpty()) return fail("No reply. It may be in ${bot?.name ?: "the bot"}'s chat.")
        replyComplete = true
        val v = voice
        if (v != null) {
            v.end()
            if (v.busy) return
        }
        finishReply()
    }

    private fun finishReply() {
        if (phase == Phase.DONE || phase == Phase.ERROR) return
        phase = Phase.DONE
        PlaybackLock.release(PlaybackLock.ASSIST)
        render()
        if (spoke && !held && reply.toString().trimEnd().trimEnd('"', '\'', ')', '\u201D').endsWith('?')) {
            // The bot asked a question: listen for the answer (same bot, same chat).
            endQuestion()
            listen(followUp = true)
            return
        }
        val delay = if (spoke) 300L else minOf(15_000L, 3_000L + reply.length * 40L)
        val gen = generation
        main.postDelayed({ if (gen == generation && phase == Phase.DONE && !held) finish() }, delay)
    }

    private fun fail(message: String) {
        voice?.stop()
        voice = null
        PlaybackLock.release(PlaybackLock.ASSIST)
        phase = Phase.ERROR
        status(message)
        render()
    }

    private fun signedOut() {
        fail("Sign in to BawtHub in the app first. Tap here to open it.")
        statusView.setOnClickListener {
            startActivity(Intent(this, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
            finish()
        }
    }

    private fun onMain(gen: Int, block: () -> Unit) {
        main.post { if (gen == generation && !isDestroyed) block() }
    }

    // ── Bots ────────────────────────────────────────────────────────────

    private fun loadSetup() {
        setup = io.submit<Setup> {
            try {
                val user = client.userId() ?: return@submit Setup(null, emptyList(), null, null)
                val bots = client.bots()
                val saved = AssistPrefs.bot(this)
                // The last chat's bot matters only without a saved assistant.
                val last = if (saved != null && bots.any { it.slug == saved }) null else client.lastChatBot()
                Setup(user, bots, last, null)
            } catch (e: AssistClient.HttpError) {
                if (e.signedOut) Setup(null, emptyList(), null, null)
                else Setup(null, emptyList(), null, "Couldn't reach BawtHub (${e.message}).")
            } catch (e: Exception) {
                Setup(null, emptyList(), null, "Couldn't reach BawtHub.")
            }
        }
        io.execute {
            val s = try { setup!!.get() } catch (_: Exception) { return@execute }
            main.post {
                if (isDestroyed) return@post
                // The saved assistant, else the last chat's bot, else the first bot.
                if (bot == null) bot = resolveBot(s)
                render()
            }
        }
    }

    /** The saved assistant, else the last chat's bot, else the first bot. */
    private fun resolveBot(s: Setup): AssistClient.Bot? {
        val saved = AssistPrefs.bot(this)
        return s.bots.firstOrNull { it.slug == saved }
            ?: s.bots.firstOrNull { it.slug == s.lastChat }
            ?: s.bots.firstOrNull()
    }

    private fun pickBot(anchor: View) {
        val bots = try { setup?.takeIf { it.isDone }?.get()?.bots } catch (_: Exception) { null }
        if (bots.isNullOrEmpty()) return
        held = true
        val menu = PopupMenu(this, anchor)
        bots.forEachIndexed { i, b -> menu.menu.add(0, i, i, b.name) }
        menu.setOnMenuItemClickListener { item ->
            val b = bots[item.itemId]
            if (b.slug != bot?.slug) {
                bot = b
                // Saved as the assistant, here and (next time the app is open) in its Settings.
                AssistPrefs.pick(this, b.slug)
                askAgain()
            }
            true
        }
        menu.show()
    }

    /** Continue as a full call with this bot in the main app. */
    private fun continueAsCall() {
        startActivity(
            Intent(this, MainActivity::class.java)
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP)
                .putExtra(MainActivity.EXTRA_ACTION, "assist")
                .putExtra(MainActivity.EXTRA_BOT, bot?.slug),
        )
        finish()
    }

    // ── View ────────────────────────────────────────────────────────────

    private fun status(text: String) {
        statusView.text = text
    }

    private fun render() {
        val name = bot?.name ?: "Assistant"
        nameView.text = "$name  ▾"
        orb.color = botColor(bot?.color)
        orb.mode = when (phase) {
            Phase.LISTENING -> OrbView.Mode.LISTENING
            Phase.SENDING, Phase.THINKING -> OrbView.Mode.THINKING
            Phase.SPEAKING -> OrbView.Mode.SPEAKING
            else -> OrbView.Mode.IDLE
        }
        when (phase) {
            Phase.LISTENING -> status("Listening")
            Phase.SENDING -> status("Sending")
            Phase.SPEAKING -> status("Speaking")
            Phase.DONE -> status("Done")
            Phase.THINKING, Phase.ERROR -> {}
        }
        statusView.setTextColor(if (phase == Phase.ERROR) 0xFFFECDD3.toInt() else 0xB3FFFFFF.toInt())
        if (phase != Phase.ERROR) statusView.setOnClickListener(null)
        if (question.isNotEmpty()) questionView.text = question
        questionView.visibility = if (questionView.text.isNullOrEmpty()) View.GONE else View.VISIBLE
        if (phase == Phase.LISTENING) {
            replyView.text = ""
            replyView.visibility = View.GONE
            questionView.text = ""
            questionView.visibility = View.GONE
        }
        micButton.setImageResource(
            when (phase) {
                Phase.LISTENING -> R.drawable.ic_assist_send
                Phase.SPEAKING -> R.drawable.ic_assist_stop
                else -> R.drawable.ic_assist_mic
            },
        )
        micButton.contentDescription = when (phase) {
            Phase.LISTENING -> "Send now"
            Phase.SPEAKING -> "Stop speaking"
            else -> "Ask again"
        }
        sizeToContent()
    }

    private fun onMic() {
        when (phase) {
            Phase.LISTENING -> speech.finish("tap")
            Phase.SPEAKING -> {
                held = true
                voice?.stop()
                voice = null
                finishReply()
            }
            else -> askAgain()
        }
    }

    private fun dp(v: Int): Int = (v * resources.displayMetrics.density).toInt()

    private fun buildViews() {
        val root = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(dp(16), dp(14), dp(12), dp(14))
        }
        val bar = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
        }
        orb = OrbView(this)
        bar.addView(orb, LinearLayout.LayoutParams(dp(44), dp(44)))
        val titles = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(dp(12), 0, dp(8), 0)
        }
        nameView = TextView(this).apply {
            setTextColor(Color.WHITE)
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 16f)
            paint.isFakeBoldText = true
            maxLines = 1
            ellipsize = TextUtils.TruncateAt.END
            minHeight = dp(28)
            gravity = Gravity.CENTER_VERTICAL
            setOnClickListener { pickBot(it) }
            contentDescription = "Switch bot"
        }
        statusView = TextView(this).apply {
            setTextColor(0xB3FFFFFF.toInt())
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 13f)
            maxLines = 3
        }
        titles.addView(nameView)
        titles.addView(statusView)
        bar.addView(titles, LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f))
        bar.addView(iconButton(R.drawable.ic_assist_call, "Continue as a call") { continueAsCall() })
        micButton = iconButton(R.drawable.ic_assist_mic, "Ask again") { onMic() }
        bar.addView(micButton)
        bar.addView(iconButton(R.drawable.ic_assist_close, "Close") { finish() })
        root.addView(bar)

        questionView = TextView(this).apply {
            setTextColor(0xCCFFFFFF.toInt())
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 15f)
            setPadding(dp(2), dp(10), dp(4), 0)
            visibility = View.GONE
        }
        root.addView(questionView)
        replyView = TextView(this).apply {
            setTextColor(Color.WHITE)
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 16f)
            setLineSpacing(0f, 1.15f)
            setPadding(dp(2), dp(8), dp(4), dp(2))
            setTextIsSelectable(true)
            visibility = View.GONE
        }
        val max = (resources.displayMetrics.heightPixels * 0.6).toInt() - dp(110)
        replyScroll = MaxHeightScrollView(this, max).apply {
            isVerticalFadingEdgeEnabled = true
            addView(replyView)
            // Reading back through a long reply: don't close under you.
            setOnTouchListener { _, _ -> held = true; false }
        }
        root.addView(replyScroll)
        setContentView(root)
        // Clear of the gesture or button bar the sheet sits on.
        val bottom = root.paddingBottom
        androidx.core.view.ViewCompat.setOnApplyWindowInsetsListener(root) { v, insets ->
            val nav = insets.getInsets(androidx.core.view.WindowInsetsCompat.Type.navigationBars()).bottom
            v.setPadding(v.paddingLeft, v.paddingTop, v.paddingRight, bottom + nav)
            insets
        }
    }

    private fun iconButton(icon: Int, label: String, onClick: () -> Unit) = ImageButton(this).apply {
        setImageResource(icon)
        contentDescription = label
        background = GradientDrawable().apply {
            shape = GradientDrawable.OVAL
            setColor(0x17FFFFFF)
            setStroke(dp(1), 0x1AFFFFFF)
        }
        setPadding(dp(10), dp(10), dp(10), dp(10))
        scaleType = android.widget.ImageView.ScaleType.FIT_CENTER
        layoutParams = LinearLayout.LayoutParams(dp(44), dp(44)).apply { marginStart = dp(6) }
        setOnClickListener { onClick() }
    }

    /** The window follows its content: a compact bar that grows with the reply (capped at 60%). */
    private fun sizeToContent() {
        if (window.attributes.height != WindowManager.LayoutParams.WRAP_CONTENT) {
            window.setLayout(WindowManager.LayoutParams.MATCH_PARENT, WindowManager.LayoutParams.WRAP_CONTENT)
        }
    }

    /**
     * A compact bottom bar with rounded top corners, lightly dimming what's
     * behind so the app stays visible; a tap above it closes it.
     */
    private fun shapeAsSheet() {
        val dp = resources.displayMetrics.density
        window.setLayout(WindowManager.LayoutParams.MATCH_PARENT, WindowManager.LayoutParams.WRAP_CONTENT)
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

/** "#rrggbb" bot colors as is; named palette colors fall back to the app's indigo. */
private fun botColor(color: String?): Int =
    try { if (color != null && color.startsWith("#")) Color.parseColor(color) else 0xFF818CF8.toInt() } catch (_: Exception) { 0xFF818CF8.toInt() }

/** The wait line while the question is queued behind another turn. */
internal fun busyLine(name: String, tool: String?): String {
    val doing = tool?.let { ", ${toolPhrase(it)}" }.orEmpty()
    return "$name is finishing another turn$doing. Yours is next."
}

/** Plain words for a tool, short enough for the status line (same as the web sheet's). */
internal fun toolPhrase(name: String): String {
    val bare = name.substringAfterLast("__").ifEmpty { name }
    return when (bare) {
        "Bash" -> "running a command"
        "Read" -> "reading files"
        "Edit" -> "editing files"
        "Write" -> "writing a file"
        "Grep", "Glob" -> "searching files"
        "WebSearch", "web_search" -> "searching the web"
        "WebFetch" -> "reading a web page"
        "Agent", "Task" -> "working with a helper"
        else -> "using ${bare.replace('_', ' ')}"
    }
}

/** A scroll view no taller than [max] px, so the sheet stops growing there. */
private class MaxHeightScrollView(context: Context, private val max: Int) : ScrollView(context) {
    override fun onMeasure(widthMeasureSpec: Int, heightMeasureSpec: Int) {
        super.onMeasure(widthMeasureSpec, MeasureSpec.makeMeasureSpec(max, MeasureSpec.AT_MOST))
    }
}

/**
 * The sheet's orb: follows your voice while listening, orbits while the bot
 * thinks, breathes while it speaks. Animates only in those states.
 */
class OrbView(context: Context) : View(context) {
    enum class Mode { IDLE, LISTENING, THINKING, SPEAKING }

    private val fill = Paint(Paint.ANTI_ALIAS_FLAG)
    private val ring = Paint(Paint.ANTI_ALIAS_FLAG).apply { style = Paint.Style.STROKE }
    private val arc = RectF()
    private var phase = 0f
    private var shown = 0f
    private var animator: ValueAnimator? = null

    var color: Int = 0xFF818CF8.toInt()
        set(v) { field = v; invalidate() }

    /** Mic loudness, 0..1. */
    var level: Float = 0f
        set(v) { field = v.coerceIn(0f, 1f); if (mode == Mode.LISTENING) invalidate() }

    var mode: Mode = Mode.IDLE
        set(v) {
            if (field == v) return
            field = v
            animator?.cancel()
            animator = null
            if (v != Mode.IDLE && isAttachedToWindow) animate(v)
            invalidate()
        }

    private fun animate(m: Mode) {
        animator = ValueAnimator.ofFloat(0f, 1f).apply {
            duration = if (m == Mode.THINKING) 1_100L else 1_600L
            repeatCount = ValueAnimator.INFINITE
            interpolator = LinearInterpolator()
            addUpdateListener { phase = it.animatedValue as Float; invalidate() }
            start()
        }
    }

    override fun onAttachedToWindow() {
        super.onAttachedToWindow()
        if (mode != Mode.IDLE && animator == null) animate(mode)
    }

    override fun onDetachedFromWindow() {
        animator?.cancel()
        animator = null
        super.onDetachedFromWindow()
    }

    override fun onDraw(canvas: Canvas) {
        val cx = width / 2f
        val cy = height / 2f
        val r = minOf(width, height) / 2f
        val core = r * 0.62f
        val pulse = when (mode) {
            Mode.LISTENING -> {
                shown += (level - shown) * 0.35f
                shown
            }
            Mode.SPEAKING -> (kotlin.math.sin(phase * 2 * Math.PI).toFloat() + 1f) / 2f * 0.6f
            else -> 0f
        }
        fill.color = color
        fill.alpha = 60
        canvas.drawCircle(cx, cy, core + (r - core) * pulse, fill)
        fill.alpha = 255
        canvas.drawCircle(cx, cy, core * (0.9f + 0.1f * pulse), fill)
        if (mode == Mode.THINKING) {
            ring.color = Color.WHITE
            ring.alpha = 200
            ring.strokeWidth = r * 0.12f
            val inset = r * 0.1f
            arc.set(inset, inset, width - inset, height - inset)
            canvas.drawArc(arc, phase * 360f, 90f, false, ring)
        }
        if (mode == Mode.LISTENING && kotlin.math.abs(level - shown) > 0.01f) postInvalidateOnAnimation()
    }
}

/**
 * The assistant bot, chosen in the app's Settings › Phone app (web storage,
 * mirrored here by MainActivity) or picked in the sheet (saved here, and
 * copied to the app's Settings the next time it's open).
 */
object AssistPrefs {
    private const val PREFS = "bawthub.assist"
    private const val BOT = "bot"
    private const val UNSYNCED = "unsynced"

    fun bot(context: Context): String? = prefs(context).getString(BOT, null)?.takeIf { it.isNotEmpty() }

    /** Picked in the sheet: wins over the app's setting until copied there. */
    fun pick(context: Context, slug: String) {
        prefs(context).edit().putString(BOT, slug).putBoolean(UNSYNCED, true).apply()
    }

    /** A sheet pick not yet copied to the app's Settings, or null. */
    fun unsynced(context: Context): String? = if (prefs(context).getBoolean(UNSYNCED, false)) bot(context) else null

    fun synced(context: Context) {
        prefs(context).edit().putBoolean(UNSYNCED, false).apply()
    }

    /** The app's setting, as read from its web storage (null: none set). */
    fun mirror(context: Context, slug: String?) {
        if (prefs(context).getBoolean(UNSYNCED, false)) return
        prefs(context).edit().putString(BOT, slug.orEmpty()).apply()
    }

    private fun prefs(context: Context) = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
}
