package com.bawthub.app

import android.content.Context
import android.content.Intent
import android.os.Bundle
import android.speech.RecognitionListener
import android.speech.RecognizerIntent
import android.speech.SpeechRecognizer

/**
 * The assistant sheet's question, heard by Android's own speech recognizer
 * (on the device when it can), so only text goes to the bot. Starts the
 * moment the sheet opens, before the page has loaded; the page reads the
 * latest state and then follows `assistSpeech` events.
 *
 * State: `listening` (with `text` so far), `final` (`text`), `error`
 * (`error`: "no-match" | "no-recognizer" | "permission" | "busy" | "failed").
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

    private fun update(next: Map<String, Any?>) {
        state = next
        emit(next)
    }

    /** Main thread only, as SpeechRecognizer requires. */
    fun start() {
        stop()
        if (!SpeechRecognizer.isRecognitionAvailable(context)) {
            update(mapOf("state" to "error", "error" to "no-recognizer"))
            return
        }
        val r = SpeechRecognizer.createSpeechRecognizer(context)
        recognizer = r
        r.setRecognitionListener(object : RecognitionListener {
            override fun onReadyForSpeech(params: Bundle?) = update(mapOf("state" to "listening", "text" to ""))
            override fun onBeginningOfSpeech() {}
            override fun onRmsChanged(rmsdB: Float) {
                // Recognizers report roughly -2 dB (silence) to 10 dB (loud speech).
                // About 25 a second is plenty for the orb and spares the bridge.
                val now = android.os.SystemClock.uptimeMillis()
                if (onLevel == null || now - lastLevelAt < 40) return
                lastLevelAt = now
                onLevel.invoke(((rmsdB + 2f) / 12f).coerceIn(0f, 1f))
            }
            override fun onBufferReceived(buffer: ByteArray?) {}
            override fun onEndOfSpeech() {}
            override fun onEvent(eventType: Int, params: Bundle?) {}

            override fun onPartialResults(partialResults: Bundle?) {
                val text = best(partialResults) ?: return
                update(mapOf("state" to "listening", "text" to text))
            }

            override fun onResults(results: Bundle?) {
                val text = best(results)
                update(
                    if (text.isNullOrBlank()) mapOf("state" to "error", "error" to "no-match")
                    else mapOf("state" to "final", "text" to text),
                )
            }

            override fun onError(error: Int) {
                // A partial transcript is still a question worth sending.
                val heard = (state["text"] as? String)?.takeIf { state["state"] == "listening" && it.isNotBlank() }
                if (heard != null && (error == SpeechRecognizer.ERROR_SPEECH_TIMEOUT || error == SpeechRecognizer.ERROR_NO_MATCH)) {
                    update(mapOf("state" to "final", "text" to heard))
                    return
                }
                update(mapOf("state" to "error", "error" to errorName(error)))
            }
        })
        r.startListening(
            Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH)
                .putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM)
                .putExtra(RecognizerIntent.EXTRA_PARTIAL_RESULTS, true)
                .putExtra(RecognizerIntent.EXTRA_PREFER_OFFLINE, true)
                .putExtra(RecognizerIntent.EXTRA_CALLING_PACKAGE, context.packageName),
        )
        update(mapOf("state" to "listening", "text" to ""))
    }

    /** Stop listening but keep what was heard: the recognizer still sends its result. */
    fun finish() {
        recognizer?.stopListening()
    }

    fun stop() {
        recognizer?.destroy()
        recognizer = null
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
