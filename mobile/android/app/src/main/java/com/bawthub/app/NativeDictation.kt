package com.bawthub.app

import android.annotation.SuppressLint
import android.media.AudioFormat
import android.media.AudioRecord
import android.media.MediaRecorder
import android.media.audiofx.NoiseSuppressor
import android.webkit.CookieManager
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import okio.ByteString.Companion.toByteString
import org.json.JSONObject
import java.util.concurrent.TimeUnit
import kotlin.math.sqrt

/**
 * Composer dictation by our own speech engine (TASK-3255): the mic is read
 * natively (AudioRecord, VOICE_RECOGNITION source, 24 kHz mono int16) and
 * streamed to the server's `/v1/stt/dictate?format=pcm16` socket, the one web
 * dictation uses. The engine behind that socket is the server's choice, so
 * swapping it needs no app change. No per-phrase restarts and no chimes: one
 * capture from start until [finish].
 *
 * Emits the same events AssistSpeech's continuous mode did, so the page is
 * unchanged: `listening` with `text` (every word so far), `final` with the
 * text (the server's cleaned wording when it sent one), or `error`.
 */
class NativeDictation(
    private val url: String,
    private val emit: (Map<String, Any?>) -> Unit,
) {
    private val words = StringBuilder()
    @Volatile private var socket: WebSocket? = null
    @Volatile private var recording = false
    @Volatile private var ended = false
    private var reader: Thread? = null

    @SuppressLint("MissingPermission") // The page asks for the mic before dictation starts.
    fun start() {
        val cookie = CookieManager.getInstance().getCookie(url.replaceFirst("ws", "http"))
        val request = Request.Builder().url(url).apply { cookie?.let { header("Cookie", it) } }.build()
        emit(mapOf("state" to "listening", "text" to ""))
        socket = client.newWebSocket(request, object : WebSocketListener() {
            override fun onMessage(webSocket: WebSocket, text: String) {
                val frame = runCatching { JSONObject(text) }.getOrNull() ?: return
                when (frame.optString("type")) {
                    "ready" -> startCapture()
                    "word" -> {
                        val word = frame.optString("text").trim()
                        if (word.isEmpty()) return
                        synchronized(words) { if (words.isNotEmpty()) words.append(' '); words.append(word) }
                        emit(mapOf("state" to "listening", "text" to heard()))
                    }
                    "done" -> {
                        val cleaned = frame.optString("text").takeIf { it.isNotBlank() }
                        end(mapOf("state" to "final", "text" to (cleaned ?: heard())))
                    }
                    "error" -> end(mapOf("state" to "error", "error" to "failed", "message" to frame.optString("message")))
                }
            }

            override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) {
                end(if (heard().isNotEmpty()) mapOf("state" to "final", "text" to heard())
                    else mapOf("state" to "error", "error" to "failed", "message" to (t.message ?: "connection failed")))
            }

            override fun onClosed(webSocket: WebSocket, code: Int, reason: String) {
                end(mapOf("state" to "final", "text" to heard()))
            }
        })
    }

    private fun heard(): String = synchronized(words) { words.toString() }

    @SuppressLint("MissingPermission")
    private fun startCapture() {
        if (recording || ended) return
        val min = AudioRecord.getMinBufferSize(SAMPLE_RATE, AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT)
        val record = try {
            AudioRecord(MediaRecorder.AudioSource.VOICE_RECOGNITION, SAMPLE_RATE, AudioFormat.CHANNEL_IN_MONO,
                AudioFormat.ENCODING_PCM_16BIT, maxOf(min, FRAME_BYTES * 4))
        } catch (e: Exception) {
            return end(mapOf("state" to "error", "error" to "permission", "message" to e.message))
        }
        if (record.state != AudioRecord.STATE_INITIALIZED) {
            record.release()
            return end(mapOf("state" to "error", "error" to "busy"))
        }
        val suppressor = if (NoiseSuppressor.isAvailable()) runCatching { NoiseSuppressor.create(record.audioSessionId)?.apply { enabled = true } }.getOrNull() else null
        recording = true
        reader = Thread {
            val frame = ByteArray(FRAME_BYTES)
            try {
                record.startRecording()
                while (recording) {
                    var filled = 0
                    while (filled < frame.size && recording) {
                        val n = record.read(frame, filled, frame.size - filled)
                        if (n <= 0) break
                        filled += n
                    }
                    if (filled == 0) break
                    socket?.send(frame.toByteString(0, filled))
                }
            } finally {
                runCatching { record.stop() }
                suppressor?.release()
                record.release()
            }
        }.apply { name = "dictation-mic"; start() }
    }

    /** The mic button: stop capture, let the server flush the tail, then `final`. */
    fun finish() {
        recording = false
        val ws = socket ?: return end(mapOf("state" to "final", "text" to heard()))
        if (!ws.send("""{"type":"stop"}""")) end(mapOf("state" to "final", "text" to heard()))
    }

    /** Cancel: drop everything, no event. */
    fun stop() {
        ended = true
        recording = false
        socket?.cancel()
        socket = null
    }

    private fun end(event: Map<String, Any?>) {
        if (ended) return
        ended = true
        recording = false
        socket?.close(1000, null)
        socket = null
        emit(event)
    }

    companion object {
        /** The server's STT rate (bawthub.constants.SAMPLE_RATE). */
        const val SAMPLE_RATE = 24000
        /** 80 ms, one STT frame. */
        const val FRAME_BYTES = 1920 * 2
        private val client by lazy { OkHttpClient.Builder().readTimeout(0, TimeUnit.MILLISECONDS).build() }
    }
}
