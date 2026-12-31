package com.bawthub.app

import android.annotation.SuppressLint
import android.webkit.CookieManager
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import okio.ByteString.Companion.toByteString
import org.json.JSONObject
import java.util.concurrent.TimeUnit

/**
 * Composer dictation by our own speech engine (TASK-3255): the mic is read
 * natively (AudioRecord, VOICE_RECOGNITION source, 24 kHz mono int16) and
 * streamed to the server's `/v1/stt/dictate?format=pcm16` socket, the one web
 * dictation uses. The engine behind that socket is the server's choice, so
 * swapping it needs no app change. No per-phrase restarts and no chimes: one
 * capture from start until [finish].
 *
 * Emits `listening` with `text` (every word so far), `final` with the
 * text (the server's cleaned wording when it sent one), or `error`. When the
 * page asked for `auto=1` (TASK-4823), a pause emits `listening` with
 * `checking`, then with the final wording and `reviewSeconds`, and `final` has `send` once they ran out.
 */
class NativeDictation(
    private val url: String,
    private val emit: (Map<String, Any?>) -> Unit,
) {
    private val words = StringBuilder()
    @Volatile private var socket: WebSocket? = null
    private val mic = MicCapture("dictation-mic")
    @Volatile private var ended = false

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
                    "checking" -> emit(mapOf("state" to "listening", "text" to heard(), "checking" to true))
                    "review" -> emit(mapOf("state" to "listening", "text" to frame.optString("text"),
                        "reviewSeconds" to frame.optDouble("seconds")))
                    "listening" -> emit(mapOf("state" to "listening", "text" to heard()))
                    "done" -> {
                        val cleaned = frame.optString("text").takeIf { it.isNotBlank() }
                        end(mapOf("state" to "final", "text" to (cleaned ?: heard()),
                            "send" to frame.optBoolean("send")))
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

    private fun startCapture() {
        if (mic.isRecording || ended) return
        val error = mic.start { frame, n -> socket?.send(frame.toByteString(0, n)) }
        if (error != null) end(mapOf("state" to "error", "error" to error))
    }

    /** The mic button: stop capture, let the server flush the tail, then `final`. */
    fun finish() {
        mic.stop()
        val ws = socket ?: return end(mapOf("state" to "final", "text" to heard()))
        if (!ws.send("""{"type":"stop"}""")) end(mapOf("state" to "final", "text" to heard()))
    }

    /** Cancel: drop everything, no event. */
    fun stop() {
        ended = true
        mic.stop()
        socket?.cancel()
        socket = null
    }

    private fun end(event: Map<String, Any?>) {
        if (ended) return
        ended = true
        mic.stop()
        socket?.close(1000, null)
        socket = null
        emit(event)
    }

    companion object {
        private val client by lazy { OkHttpClient.Builder().readTimeout(0, TimeUnit.MILLISECONDS).build() }
    }
}
