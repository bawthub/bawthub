package com.bawthub.app

import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.os.Build
import android.os.Bundle
import android.speech.RecognitionListener
import android.speech.RecognitionService
import android.speech.RecognizerIntent
import android.speech.SpeechRecognizer

/**
 * The assistant sheet's question, heard by Android's own speech recognizer
 * (on the device when it can), so only text goes to the bot. Starts the
 * moment the sheet opens, before the page has loaded; the page reads the
 * latest state and then follows `assistSpeech` events.
 *
 * State: `listening` (with `text` so far), `final` (`text`), `error`
 * (`error`: "no-match" | "no-recognizer" | "permission" | "busy" | "failed",
 * plus `code`, Android's SpeechRecognizer error number, for the server log).
 *
 * The recognizer is Google's when it's installed, in its online (server
 * quality) mode: the phone's default service can be a vendor one (Samsung's
 * Bixby) that mishears ordinary words. `service` in each result and error
 * names the service that answered, for the server log.
 *
 * Any other failure is retried once on the phone's default service: a
 * recognizer that isn't ready yet otherwise ends the question before it starts.
 */
class AssistSpeech(
    private val context: Context,
    /** Mic loudness, 0..1, while listening (drives the sheet's orb). */
    private val onLevel: ((Float) -> Unit)? = null,
    /**
     * Composer dictation: keep listening through pauses until [finish] (the
     * mic button), restarting the recognizer after each phrase; `listening`
     * carries everything heard so far and `final` comes only on [finish].
     */
    private val continuous: Boolean = false,
    /**
     * The assistant sheet: continuous listening that ends by itself after this
     * much quiet once words were heard, so a pause mid-question doesn't cut it.
     */
    private val endSilenceMs: Long? = null,
    /** With [endSilenceMs]: give up after this long with no words at all. */
    private val noWordsLimitMs: Long = IDLE_LIMIT_MS,
    private val emit: (Map<String, Any?>) -> Unit,
) {
    @Volatile var state: Map<String, Any?> = mapOf("state" to "idle")
        private set

    private var recognizer: SpeechRecognizer? = null
    private var lastLevelAt = 0L
    private var retried = false
    private var service: String = "default"
    private var component: ComponentName? = null
    /** Continuous mode: the phrases already finished, and whether [finish] was asked for. */
    private var committed = ""
    /** Continuous mode: each finished phrase once, in order, and the current phrase's live words. */
    private val phrases = mutableListOf<String>()
    private var partial = ""
    private var finishing = false
    private var lastWordsAt = 0L
    /** This question: when listening began, whether speech was heard, and how often an early "no match" restarted it. */
    private var listenedAt = 0L
    private var speechBegan = false
    private var earlyRestarts = 0
    /** Continuous mode: other recognizer errors in a row, each answered by listening again. */
    private var softErrors = 0
    /**
     * TASK-3105: this utterance's fullest partial (most words, latest on ties,
     * with any head a reset partial dropped put back), the fallback when the
     * final result chops the first words or never comes (error 7).
     */
    private var fullest = ""
    private val handler = android.os.Handler(android.os.Looper.getMainLooper())
    /** [endSilenceMs]: when the words last changed, and why listening ended (for the server log). */
    private var heardAt = 0L
    private var lastHeard = ""
    private var endReason = ""
    private var ended = false
    /**
     * TASK-3244: Google's recognizer plays an earcon (open/success/no_input) on
     * every start and end, on the notification stream. Composer dictation
     * restarts it after each phrase, so the phone beeps mid-sentence. Mute the
     * notification stream while dictating; media (read-aloud) is untouched.
     */
    private var mutedNotify = false
    private val audio by lazy { context.getSystemService(Context.AUDIO_SERVICE) as android.media.AudioManager }

    private fun muteEarcons(mute: Boolean) {
        if (!continuous || mute == mutedNotify) return
        try {
            if (mute && audio.isStreamMute(android.media.AudioManager.STREAM_NOTIFICATION)) return
            audio.adjustStreamVolume(
                android.media.AudioManager.STREAM_NOTIFICATION,
                if (mute) android.media.AudioManager.ADJUST_MUTE else android.media.AudioManager.ADJUST_UNMUTE,
                0,
            )
            mutedNotify = mute
        } catch (e: SecurityException) {
            // Do Not Disturb policy can refuse it; dictation still works, just with beeps.
            android.util.Log.d("BawtDictation", "earcon mute refused")
        }
    }
    private val ticker = android.os.Handler(android.os.Looper.getMainLooper())
    private val tick = object : Runnable {
        override fun run() {
            val quiet = endSilenceMs ?: return
            if (ended || finishing) return
            val now = android.os.SystemClock.uptimeMillis()
            if (lastHeard.isNotEmpty() && now - heardAt >= quiet) return finish("silence")
            if (lastHeard.isEmpty() && now - listenedAt >= noWordsLimitMs) return finish("no-words")
            ticker.postDelayed(this, 200)
        }
    }

    /** [endSilenceMs]: new words push the end back. */
    private fun heard(text: String?) {
        val t = text?.trim().orEmpty()
        if (t.isEmpty() || t == lastHeard) return
        lastHeard = t
        heardAt = android.os.SystemClock.uptimeMillis()
    }

    private fun update(given: Map<String, Any?>) {
        val terminal = given["state"] == "final" || given["state"] == "error"
        if (terminal && ended) return
        val tagged = if (continuous) given + mapOf("phrases" to phrases.toList(), "partial" to partial) else given
        val next = if (terminal) tagged + ("end" to endReason.ifEmpty { "recognizer" }) else tagged
        if (terminal) {
            ended = true
            ticker.removeCallbacksAndMessages(null)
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
        earlyRestarts = 0
        softErrors = 0
        listenedAt = android.os.SystemClock.uptimeMillis()
        committed = ""
        phrases.clear()
        partial = ""
        finishing = false
        lastWordsAt = android.os.SystemClock.uptimeMillis()
        lastHeard = ""
        endReason = ""
        ended = false
        ticker.removeCallbacksAndMessages(null)
        muteEarcons(true)
        listen(googleService())
        if (endSilenceMs != null) ticker.postDelayed(tick, 200)
    }

    /** Continuous mode: [text] is a finished phrase; it is recorded exactly once. */
    private fun commitPhrase(text: String) {
        phrases.add(text)
        committed = joined(text)
        partial = ""
    }

    private fun joined(text: String?): String =
        listOf(committed, text?.trim().orEmpty()).filter { it.isNotEmpty() }.joinToString(" ")

    /**
     * Continuous mode, a phrase ended ([text] its words, if any): carry on
     * listening, or end with everything heard once [finish] was asked for or
     * after [IDLE_LIMIT_MS] without a word (a forgotten mic shouldn't stay open).
     */
    private fun phraseEnded(text: String?) {
        val now = android.os.SystemClock.uptimeMillis()
        if (ended) return
        if (!text.isNullOrBlank()) {
            commitPhrase(text.trim())
            lastWordsAt = now
            softErrors = 0
            heard(committed)
        }
        partial = ""
        val idle = now - lastWordsAt > IDLE_LIMIT_MS
        if (finishing || idle) {
            if (idle && endReason.isEmpty()) endReason = "idle"
            update(
                if (committed.isBlank()) mapOf("state" to "error", "error" to "no-match", "service" to service)
                else mapOf("state" to "final", "text" to committed, "service" to service),
            )
            return
        }
        update(mapOf("state" to "listening", "text" to committed))
        val c = component
        // A moment's gap: a recognizer started the instant the last one ended can answer "busy".
        handler.postDelayed({ if (ended) return@postDelayed; if (!finishing) listen(c, restart = true) else phraseEnded(null) }, 150)
    }

    /** A delayed restart may still run: the dictation is neither ending (Stop tapped) nor over. */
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
        this.component = component
        speechBegan = false
        fullest = ""
        if (!SpeechRecognizer.isRecognitionAvailable(context)) {
            update(mapOf("state" to "error", "error" to "no-recognizer"))
            return
        }
        service = component?.packageName ?: "default"
        val r = if (component != null) SpeechRecognizer.createSpeechRecognizer(context, component)
            else SpeechRecognizer.createSpeechRecognizer(context)
        recognizer = r
        r.setRecognitionListener(object : RecognitionListener {
            override fun onReadyForSpeech(params: Bundle?) {
                trace("ready")
                update(mapOf("state" to "listening", "text" to committed))
            }
            override fun onBeginningOfSpeech() { trace("begin"); speechBegan = true }
            override fun onRmsChanged(rmsdB: Float) {
                // Recognizers report roughly -2 dB (silence) to 10 dB (loud speech).
                // About 25 a second is plenty for the orb and spares the bridge.
                val now = android.os.SystemClock.uptimeMillis()
                if (onLevel == null || now - lastLevelAt < 40) return
                lastLevelAt = now
                onLevel.invoke(((rmsdB + 2f) / 12f).coerceIn(0f, 1f))
            }
            override fun onBufferReceived(buffer: ByteArray?) {}
            override fun onEndOfSpeech() = trace("end-of-speech")
            override fun onEvent(eventType: Int, params: Bundle?) {}

            override fun onPartialResults(partialResults: Bundle?) {
                val raw = best(partialResults)
                trace("partial", raw, partialResults?.getString("android.speech.extra.UNSTABLE_TEXT"))
                if (raw == null) return
                // Composer dictation only: a reset partial that only lost the
                // utterance's first words gets them back. The assistant sheet
                // auto-sends, so it shows the recognizer's words untouched.
                val text = if (continuous) DictationPick.restoreHead(fullest, raw) else raw
                if (text != raw) android.util.Log.d("BawtDictation", "head-restored rawWords=${DictationPick.words(raw).size} words=${DictationPick.words(text).size}")
                if (continuous && DictationPick.words(text).size >= DictationPick.words(fullest).size) fullest = text
                if (continuous) {
                    partial = text.trim()
                    heard(joined(text))
                }
                update(mapOf("state" to "listening", "text" to if (continuous) joined(text) else text))
            }

            override fun onResults(results: Bundle?) {
                val final = best(results)
                trace("results", final)
                val text = commitText(final)
                if (continuous) return phraseEnded(text)
                if (text.isNullOrBlank() && !speechBegan && earlyRestarts < 3 &&
                        android.os.SystemClock.uptimeMillis() - listenedAt < EARLY_WINDOW_MS) {
                    earlyRestarts++
                    val c = component
                    handler.postDelayed({ if (live(r)) listen(c, restart = true) }, 250)
                    return
                }
                update(
                    if (text.isNullOrBlank()) mapOf("state" to "error", "error" to "no-match")
                    else mapOf("state" to "final", "text" to text, "service" to service),
                )
            }

            override fun onError(error: Int) {
                trace("error $error")
                // Google's recognizer sometimes answers "no match" at once, before
                // any speech (mic not ready yet): listen again rather than give up.
                val early = !speechBegan && android.os.SystemClock.uptimeMillis() - listenedAt < EARLY_WINDOW_MS
                if (!continuous && early && earlyRestarts < 3 &&
                        (error == SpeechRecognizer.ERROR_NO_MATCH || error == SpeechRecognizer.ERROR_SPEECH_TIMEOUT)) {
                    earlyRestarts++
                    val c = component
                    handler.postDelayed({ if (live(r)) listen(c, restart = true) }, 250)
                    return
                }
                if (continuous && (error == SpeechRecognizer.ERROR_SPEECH_TIMEOUT || error == SpeechRecognizer.ERROR_NO_MATCH ||
                        (finishing && error == SpeechRecognizer.ERROR_CLIENT))) {
                    // A pause, or the recognizer's answer to [finish]: keep the last partial words.
                    return phraseEnded(commitText(null))
                }
                // A busy or reconnecting recognizer between phrases: carry on after a moment.
                if (continuous && !finishing && softErrors < 5 && error != SpeechRecognizer.ERROR_INSUFFICIENT_PERMISSIONS) {
                    softErrors++
                    commitText(null)?.let { commitPhrase(it) }
                    val c = component
                    handler.postDelayed({ if (recognizer !== r || ended) return@postDelayed; if (finishing) phraseEnded(null) else listen(c, restart = true) }, 400)
                    return
                }
                if (continuous && committed.isNotBlank()) {
                    update(mapOf("state" to "final", "text" to committed, "service" to service))
                    return
                }
                // A partial transcript is still a question worth sending.
                val heard = (state["text"] as? String)?.takeIf { state["state"] == "listening" && it.isNotBlank() }
                if (heard != null && (error == SpeechRecognizer.ERROR_SPEECH_TIMEOUT || error == SpeechRecognizer.ERROR_NO_MATCH)) {
                    update(mapOf("state" to "final", "text" to heard, "service" to service))
                    return
                }
                val name = errorName(error)
                if (name == "failed" && !retried && heard == null) {
                    retried = true
                    handler.postDelayed({ if (live(r)) listen(null) }, 300)
                    return
                }
                update(mapOf("state" to "error", "error" to name, "code" to error, "retried" to retried, "service" to service, "earlyRestarts" to earlyRestarts))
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
        if (!restart) update(mapOf("state" to "listening", "text" to committed))
    }

    /**
     * The utterance's words to keep: [final] (null when none came) or the
     * fullest partial, by [DictationPick.choose]; logs which (counts only).
     */
    private fun commitText(final: String?): String? {
        val pick = if (continuous) DictationPick.choose(final, fullest) else final
        val n = { t: String? -> DictationPick.words(t).size }
        android.util.Log.d("BawtDictation", "commit source=${if (pick == null) "none" else if (pick == final) "final" else if (final.isNullOrBlank()) "partial" else "head-restored"} finalWords=${n(final)} fullestWords=${n(fullest)} keptWords=${n(pick)}")
        fullest = ""
        return pick
    }

    /** Stop listening but keep what was heard: the recognizer still sends its result. */
    fun finish(reason: String = "tap") {
        trace("finish $reason")
        if (ended) return
        if (endReason.isEmpty()) endReason = reason
        finishing = true
        if (recognizer == null && continuous) return phraseEnded(null)
        recognizer?.stopListening()
        // A recognizer that never answers stopListening (or one already between
        // phrases) still ends the question with what was heard.
        if (continuous) ticker.postDelayed({ phraseEnded(null) }, 2_000)
    }

    fun stop() {
        trace("stop")
        ticker.removeCallbacksAndMessages(null)
        dropRecognizer()
        // Unmute after the last recognizer's closing earcon would have played.
        if (mutedNotify) handler.postDelayed({ if (recognizer == null) muteEarcons(false) }, 600)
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
        val ms = android.os.SystemClock.uptimeMillis() - listenedAt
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
            "+${ms}ms $event$detail committedWords=${committed.split(' ').count { it.isNotBlank() }} partialWords=${partial.split(' ').count { it.isNotBlank() }}",
        )
    }

    private companion object {
        /** Continuous dictation ends itself after this long without a word. */
        const val IDLE_LIMIT_MS = 30_000L
        /** A question's "no match" this soon after the sheet opened, with no speech heard, is retried. */
        const val EARLY_WINDOW_MS = 5_000L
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
