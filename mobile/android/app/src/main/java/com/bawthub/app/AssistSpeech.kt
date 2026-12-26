package com.bawthub.app

import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.media.AudioManager
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.speech.RecognitionListener
import android.speech.RecognitionService
import android.speech.RecognizerIntent
import android.speech.SpeechRecognizer

/**
 * The assistant sheet's question, heard by Android's own speech recognizer
 * (on the device when it can), so only text goes to the bot. Starts the
 * moment the sheet opens and listens through pauses: the recognizer is started
 * again after each phrase until [AssistQuestion] says the question is over.
 *
 * State: `listening` (with `text` so far), `final` (`text`), `error`
 * (`error`: "no-match" | "no-recognizer" | "permission" | "busy" | "failed").
 *
 * The recognizer is Google's when it's installed, in its online (server
 * quality) mode: the phone's default service can be a vendor one (Samsung's
 * Bixby) that mishears ordinary words.
 *
 * Any other failure before the first word is retried once on the phone's default
 * service: a recognizer that isn't ready yet otherwise ends the question before it starts.
 */
class AssistSpeech(
    private val context: Context,
    /** Mic loudness, 0..1, while listening (drives the sheet's orb). */
    private val onLevel: ((Float) -> Unit)? = null,
    private val emit: (Map<String, Any?>) -> Unit,
) {
    @Volatile var state: Map<String, Any?> = mapOf("state" to "idle")
        private set

    private var recognizer: SpeechRecognizer? = null
    private var lastLevelAt = 0L
    private var retried = false
    private var finishing = false
    private var listenedAt = 0L
    private val question = AssistQuestion()
    private val handler = Handler(Looper.getMainLooper())
    private var ended = false

    /** Watches for the question's end, however the recognizer is doing. */
    private val clock = Handler(Looper.getMainLooper())
    private val tick = object : Runnable {
        override fun run() {
            if (question.isOver(now())) finish("quiet") else clock.postDelayed(this, 100)
        }
    }

    /**
     * Google's recognizer plays a tone whenever it starts and ends, on the
     * notification stream. The first start is worth hearing; after that they
     * would say "stopped" at every pause, so the stream is muted until the end.
     */
    private var muted = false
    private val audio by lazy { context.getSystemService(Context.AUDIO_SERVICE) as AudioManager }

    private fun muteTones(mute: Boolean) {
        if (mute == muted) return
        if (mute && audio.isStreamMute(AudioManager.STREAM_NOTIFICATION)) return
        try {
            audio.adjustStreamVolume(
                AudioManager.STREAM_NOTIFICATION,
                if (mute) AudioManager.ADJUST_MUTE else AudioManager.ADJUST_UNMUTE,
                0,
            )
            muted = mute
        } catch (e: SecurityException) {
            // Do Not Disturb can refuse it; listening still works, with tones.
            trace("mute refused")
        }
    }

    private fun now(): Long = SystemClock.uptimeMillis()

    private fun update(next: Map<String, Any?>) {
        val terminal = next["state"] == "final" || next["state"] == "error"
        if (terminal && ended) return
        if (terminal) {
            ended = true
            clock.removeCallbacksAndMessages(null)
        }
        state = next
        emit(next)
        // Done listening: let go of the recognizer now, so a Bluetooth headset
        // leaves the mono call mode it opened for the mic and returns to media.
        if (terminal) {
            val done = recognizer
            handler.post { if (recognizer === done) stop() }
        }
    }

    /** Main thread only, as SpeechRecognizer requires. */
    fun start() {
        retried = false
        listenedAt = now()
        question.start(listenedAt)
        finishing = false
        ended = false
        clock.removeCallbacksAndMessages(null)
        listen(googleService())
        clock.post(tick)
    }

    private fun listening() = update(mapOf("state" to "listening", "text" to question.text))

    /** The question as heard so far, or [error] when there are no words. */
    private fun deliver(error: String = "no-match") = update(
        if (question.text.isEmpty()) mapOf("state" to "error", "error" to error)
        else mapOf("state" to "final", "text" to question.text),
    )

    /** The recognizer finished a phrase as [words] (null: none returned). It isn't the end of the question. */
    private fun phraseEnded(r: SpeechRecognizer, component: ComponentName?, words: String?) {
        question.phraseEnded(words, now())
        if (finishing) return deliver()
        listening()
        listenAgain(r, component, RESTART_MS)
    }

    private fun listenAgain(r: SpeechRecognizer, component: ComponentName?, delay: Long) {
        muteTones(true)
        handler.postDelayed({ if (live(r)) listen(component, restart = true) }, delay)
    }

    /** A delayed restart may still run: the question is neither ending (Stop tapped) nor over. */
    private fun live(r: SpeechRecognizer?): Boolean = recognizer === r && !finishing && !ended

    /** Google's recognition service, when the phone has one. */
    private fun googleService(): ComponentName? {
        val found = context.packageManager.queryIntentServices(Intent(RecognitionService.SERVICE_INTERFACE), 0)
            .mapNotNull { it.serviceInfo }
        val pick = GOOGLE_PACKAGES.firstNotNullOfOrNull { pkg -> found.firstOrNull { it.packageName == pkg } }
        return pick?.let { ComponentName(it.packageName, it.name) }
    }

    private fun listen(component: ComponentName?, restart: Boolean = false) {
        trace(if (restart) "restart" else "start", component?.packageName)
        dropRecognizer()
        if (!SpeechRecognizer.isRecognitionAvailable(context)) {
            update(mapOf("state" to "error", "error" to "no-recognizer"))
            return
        }
        val r = if (component != null) SpeechRecognizer.createSpeechRecognizer(context, component)
            else SpeechRecognizer.createSpeechRecognizer(context)
        recognizer = r
        r.setRecognitionListener(object : RecognitionListener {
            override fun onReadyForSpeech(params: Bundle?) {
                trace("ready")
                listening()
            }
            override fun onBeginningOfSpeech() {
                trace("begin")
                muteTones(true)
                question.voiceStarted(now())
            }
            override fun onRmsChanged(rmsdB: Float) {
                // Recognizers report roughly -2 dB (silence) to 10 dB (loud speech).
                // About 25 a second is plenty for the orb and spares the bridge.
                val now = now()
                if (onLevel == null || now - lastLevelAt < 40) return
                lastLevelAt = now
                onLevel.invoke(((rmsdB + 2f) / 12f).coerceIn(0f, 1f))
            }
            override fun onBufferReceived(buffer: ByteArray?) {}
            override fun onEndOfSpeech() = trace("end-of-speech")
            override fun onEvent(eventType: Int, params: Bundle?) {}

            override fun onPartialResults(partialResults: Bundle?) {
                val text = best(partialResults)
                trace("partial", text, partialResults?.getString("android.speech.extra.UNSTABLE_TEXT"))
                if (text == null) return
                question.partial(text, now())
                listening()
            }

            override fun onResults(results: Bundle?) {
                val text = best(results)
                trace("results", text)
                phraseEnded(r, component, text)
            }

            override fun onError(error: Int) {
                trace("error $error")
                val name = errorName(error)
                when {
                    // A pause, or the recognizer wasn't ready yet: the words so far stand.
                    name == "no-match" || finishing -> phraseEnded(r, component, null)
                    // Still letting go of the last phrase.
                    name == "busy" -> listenAgain(r, component, RETRY_MS)
                    // With words heard, keep trying: the question ends by its own quiet, not by an error.
                    name == "failed" && question.text.isNotEmpty() -> {
                        question.phraseEnded(null, now())
                        listenAgain(r, component, RETRY_MS)
                    }
                    name == "failed" && !retried -> {
                        retried = true
                        listenAgain(r, null, RETRY_MS)
                    }
                    else -> deliver(name)
                }
            }
        })
        r.startListening(
            Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH)
                .putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM)
                .putExtra(RecognizerIntent.EXTRA_LANGUAGE, java.util.Locale.getDefault().toLanguageTag())
                .putExtra(RecognizerIntent.EXTRA_PARTIAL_RESULTS, true)
                // Don't end on a short pause or before the first word.
                .putExtra(RecognizerIntent.EXTRA_SPEECH_INPUT_COMPLETE_SILENCE_LENGTH_MILLIS, 2000L)
                .putExtra(RecognizerIntent.EXTRA_SPEECH_INPUT_POSSIBLY_COMPLETE_SILENCE_LENGTH_MILLIS, 1500L)
                .putExtra(RecognizerIntent.EXTRA_SPEECH_INPUT_MINIMUM_LENGTH_MILLIS, 3000L)
                .putExtra(RecognizerIntent.EXTRA_PREFER_OFFLINE, false)
                .putExtra(RecognizerIntent.EXTRA_CALLING_PACKAGE, context.packageName)
                .apply {
                    // Punctuation and capitals in the result (Android 13+); recognizers without it ignore the extra.
                    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                        putExtra(RecognizerIntent.EXTRA_ENABLE_FORMATTING, RecognizerIntent.FORMATTING_OPTIMIZE_QUALITY)
                    }
                },
        )
        if (!restart) listening()
    }

    /** Stop listening but keep what was heard: the recognizer still sends its result. */
    fun finish(reason: String = "tap") {
        trace("finish $reason")
        if (ended) return
        finishing = true
        clock.removeCallbacksAndMessages(null)
        if (question.settled) return deliver()
        recognizer?.stopListening()
        // A recognizer that never answers still ends the question with what was heard.
        clock.postDelayed({ deliver() }, FINISH_MS)
    }

    fun stop() {
        trace("stop")
        clock.removeCallbacksAndMessages(null)
        dropRecognizer()
        // Once the recognizer's closing tone would have played.
        if (muted) handler.postDelayed({ if (recognizer == null) muteTones(false) }, 600)
    }

    private fun dropRecognizer() {
        handler.removeCallbacksAndMessages(null)
        recognizer?.destroy()
        recognizer = null
    }

    /** [trace]: the last reported text's first word, only to compare with the next (never logged). */
    private var traceFirst = ""

    /**
     * One logcat line per recognizer event (tag BawtDictation, TASK-3105): ms
     * since listening began, word and character counts, and whether the first
     * word changed since the last report (a segment restart). Never the words.
     */
    private fun trace(event: String, text: String? = null, unstable: String? = null) {
        val ms = now() - listenedAt
        var detail = ""
        if (text != null) {
            val words = text.trim().split(Regex("\\s+")).filter { it.isNotEmpty() }
            val first = words.firstOrNull()?.lowercase()?.trim { !it.isLetterOrDigit() }.orEmpty()
            detail = " words=${words.size} chars=${text.length} firstChanged=${traceFirst.isNotEmpty() && first != traceFirst}"
            traceFirst = first
        }
        if (event == "start" || event == "restart") traceFirst = ""
        if (!unstable.isNullOrBlank()) detail += " unstableChars=${unstable.length}"
        android.util.Log.d(
            "BawtDictation",
            "+${ms}ms $event$detail",
        )
    }

    private companion object {
        /** Started the instant the last phrase ends, a recognizer can answer "busy". */
        const val RESTART_MS = 150L
        const val RETRY_MS = 400L
        const val FINISH_MS = 2_000L
        /** The Google app's recognizer first, then Speech Services by Google. */
        val GOOGLE_PACKAGES = listOf("com.google.android.googlequicksearchbox", "com.google.android.tts")
    }

    private fun best(bundle: Bundle?): String? =
        bundle?.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION)?.firstOrNull()?.trim()?.takeIf { it.isNotEmpty() }

    private fun errorName(error: Int): String = when (error) {
        SpeechRecognizer.ERROR_NO_MATCH, SpeechRecognizer.ERROR_SPEECH_TIMEOUT -> "no-match"
        SpeechRecognizer.ERROR_INSUFFICIENT_PERMISSIONS -> "permission"
        SpeechRecognizer.ERROR_RECOGNIZER_BUSY -> "busy"
        else -> "failed"
    }
}
