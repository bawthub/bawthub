package com.bawthub.app

import android.content.Context
import android.webkit.CookieManager
import org.json.JSONArray
import org.json.JSONObject
import java.io.BufferedReader
import java.io.ByteArrayOutputStream
import java.io.IOException
import java.net.HttpURLConnection
import java.net.URL
import java.net.URLEncoder
import java.util.UUID

/**
 * The app's own plain HTTP calls to a BawtHub server (the assistant sheet, a
 * notification's pictures), signed in with the main app's web view cookies (no login of its own).
 * The same endpoints the web app uses: who you are, the bots, the last chat's
 * bot, sending a chat message, the app event stream for a queued reply, and
 * speech in the bot's voice. Blocking: call from a background thread.
 */
class AssistClient(context: Context, server: String = Servers.current(context).url) {
    val server: String = server.trimEnd('/')

    data class Bot(val slug: String, val name: String, val voice: String?, val color: String?)

    /** Ends a streaming request from another thread (the sheet closing, a new question). */
    class Cancel {
        @Volatile var cancelled = false
            private set
        @Volatile private var conn: HttpURLConnection? = null

        fun attach(c: HttpURLConnection) {
            conn = c
            if (cancelled) c.disconnect()
        }

        fun cancel() {
            cancelled = true
            try { conn?.disconnect() } catch (_: Exception) {}
        }
    }

    class HttpError(val status: Int, message: String) : IOException(message) {
        val signedOut: Boolean get() = isSignedOut(status)
    }

    /**
     * The app's user id, or null when it has none. A server with an identity
     * proxy or sign-in reports it from /api/chat/auth. A server without one
     * (dev) reports no one there: the web app names its user in the
     * `bawthub-subject` cookie, which every request here also carries and the
     * server validates, so that cookie is the user (see frontend selectedUser.ts).
     */
    fun userId(): String? {
        val body = JSONObject(get("/api/chat/auth"))
        return body.optString("user").takeIf { it.isNotEmpty() && it != "null" }
            ?: body.optString("entity_id").takeIf { it.isNotEmpty() && it != "null" }
            ?: subjectCookie()
    }

    private fun subjectCookie(): String? =
        CookieManager.getInstance().getCookie(server)?.split(';')
            ?.map { it.trim() }
            ?.firstOrNull { it.startsWith("bawthub-subject=") }
            ?.substringAfter('=')
            ?.let { try { java.net.URLDecoder.decode(it, "UTF-8") } catch (_: Exception) { it } }
            ?.takeIf { USER_ID.matches(it) && it != "default" && it != "system" }

    private companion object {
        /** Same shape as the web app's USER_ID_RE. */
        val USER_ID = Regex("^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$")
        const val MAX_PICTURE_BYTES = 10 * 1024 * 1024
    }

    /** Bots in the server's order, minus those tagged inactive. */
    fun bots(): List<Bot> {
        val data = JSONObject(get("/api/chat/bots")).optJSONArray("data") ?: JSONArray()
        val overrides = voiceOverrides()
        return (0 until data.length()).mapNotNull { i ->
            val b = data.optJSONObject(i) ?: return@mapNotNull null
            val slug = b.optString("slug").takeIf { it.isNotEmpty() } ?: return@mapNotNull null
            val tags = b.optJSONArray("tags")
            if (tags != null && (0 until tags.length()).any { tags.optString(it).equals("inactive", true) }) return@mapNotNull null
            // effective_voice is the server's resolved voice; older servers only have the bot's own.
            // The user's chat voice pick for this bot wins, as in the app's chat.
            val voice = overrides[slug]
                ?: if (b.has("effective_voice")) b.optString("effective_voice") else b.optString("default_voice")
            Bot(slug, b.optString("name").ifEmpty { slug }, voice.trim().takeIf { it.isNotEmpty() && it != "null" },
                b.optString("color").takeIf { it.isNotEmpty() && it != "null" })
        }
    }

    /** The user's per-bot chat voice picks (`chat-voice-override`: slug → voice id). */
    private fun voiceOverrides(): Map<String, String> = try {
        val prefs = JSONObject(get("/api/preferences"))
        val p = prefs.optJSONObject("data") ?: prefs
        val o = p.optJSONObject("chat-voice-override")
            ?: p.optString("chat-voice-override").takeIf { it.startsWith("{") }?.let(::JSONObject)
        o?.keys()?.asSequence()
            ?.mapNotNull { k -> o.optString(k).trim().takeIf { it.isNotEmpty() && it != "null" }?.let { k to it } }
            ?.toMap().orEmpty()
    } catch (_: Exception) {
        emptyMap()
    }

    /** The bot of the last chat opened in the app, if any. */
    fun lastChatBot(): String? = try {
        val prefs = JSONObject(get("/api/preferences"))
        val v = (prefs.optJSONObject("data") ?: prefs).opt("bawthub-selected-bot")
        (v as? String)?.takeIf { it.isNotEmpty() }
    } catch (_: Exception) {
        null
    }

    interface ReplyListener {
        /** The bot was busy: the question waits for its next turn (follow it on the app stream). */
        fun onQueued()
        fun onText(delta: String)
        fun onTool(name: String)
    }

    /**
     * Sends [text] to [bot] as an ordinary chat message, spoken style, and
     * reads its reply as it streams. Returns normally once the reply (or the
     * queued receipt) is complete; throws on failure.
     */
    fun send(bot: String, user: String, text: String, messageId: String, listener: ReplyListener, cancel: Cancel) {
        val body = JSONObject()
            .put("messages", JSONArray().put(JSONObject().put("role", "user").put("content", text)))
            .put("botId", bot)
            .put("user", user)
            .put("inject_user_prefix", false)
            .put("tts_mode", true)
            .put("assistant_mode", true)
            .put("user_message_id", messageId)
            .put("assistant_message_id", UUID.randomUUID().toString())
        val c = open("/api/chat", read = 300_000)
        cancel.attach(c)
        try {
            c.requestMethod = "POST"
            c.doOutput = true
            c.setRequestProperty("Content-Type", "application/json")
            c.setRequestProperty("Accept", "text/event-stream")
            c.outputStream.use { it.write(body.toString().toByteArray()) }
            if (c.responseCode !in 200..299) throw HttpError(c.responseCode, errorText(c))
            c.inputStream.bufferedReader().use { r ->
                sse(r, cancel) { _, data ->
                    if (data == "[DONE]") return@sse false
                    val p = try { JSONObject(data) } catch (_: Exception) { return@sse true }
                    when (p.optString("object")) {
                        "chat.completion.queued", "chat.completion.in_flight" -> {
                            listener.onQueued()
                            return@sse false
                        }
                        "service.warning" -> return@sse true
                    }
                    p.optJSONObject("error")?.let { throw IOException(it.optString("message", "The bot failed")) }
                    val choice = p.optJSONArray("choices")?.optJSONObject(0) ?: return@sse true
                    val delta = choice.optJSONObject("delta")
                    delta?.optJSONArray("tool_calls")?.let { calls ->
                        for (i in 0 until calls.length()) {
                            calls.optJSONObject(i)?.optJSONObject("function")?.optString("name")
                                ?.takeIf { it.isNotEmpty() }?.let(listener::onTool)
                        }
                    }
                    delta?.optString("content")?.takeIf { it.isNotEmpty() && delta.opt("content") != JSONObject.NULL }
                        ?.let(listener::onText)
                    true
                }
            }
        } finally {
            c.disconnect()
        }
    }

    interface StreamListener {
        /** Another turn of this bot is running [tool] (null: no tool right now). */
        fun onOtherTool(tool: String?)
        fun onOwnStart()
        fun onOwnTool(name: String)
        fun onOwnText(delta: String)
        /** This question's turn ended; [status] is the server's ("completed", "error", …). */
        fun onOwnEnd(status: String)
    }

    /**
     * The app event stream for one bot, the one the web app's chat listens
     * to: follows the turn that answers [messageId] (and what any turn ahead
     * of it is doing) until that turn ends or [cancelled]. Blocking.
     */
    fun follow(bot: String, user: String, messageId: String, listener: StreamListener, cancel: Cancel) {
        val q = "bot_id=${enc(bot)}&user_id=${enc(user)}&consumer_id=${enc("assist-" + UUID.randomUUID())}"
        val c = open("/api/chat/proxy/v1/ws?$q", read = 60_000)
        cancel.attach(c)
        try {
            c.setRequestProperty("Accept", "text/event-stream")
            if (c.responseCode !in 200..299) throw HttpError(c.responseCode, errorText(c))
            var ownTurn: String? = null
            c.inputStream.bufferedReader().use { r ->
                sse(r, cancel) { event, data ->
                    if (event != "event") return@sse true
                    val e = try { JSONObject(data) } catch (_: Exception) { return@sse true }
                    if (e.optString("bot_id") != bot) return@sse true
                    val turn = e.optString("turn_id")
                    val own = e.optString("trigger_message_id") == messageId || (ownTurn != null && turn == ownTurn)
                    when (e.optString("_type")) {
                        "turn_start" -> if (own) {
                            ownTurn = turn
                            listener.onOwnStart()
                        }
                        "tool_event" -> {
                            val name = e.optString("tool_name")
                            val starting = e.optString("event") == "tool_start"
                            if (own) { if (starting) listener.onOwnTool(name) }
                            else listener.onOtherTool(if (starting) name else null)
                        }
                        "text_delta" -> if (own) {
                            if (ownTurn == null) { ownTurn = turn; listener.onOwnStart() }
                            listener.onOwnText(e.optString("delta"))
                        }
                        "turn_complete" -> if (own && turn == ownTurn) {
                            listener.onOwnEnd(e.optString("status"))
                            return@sse false
                        } else if (!own) listener.onOtherTool(null)
                    }
                    true
                }
            }
        } finally {
            c.disconnect()
        }
    }

    /** One stretch of speech in [voice], as an mp3. */
    fun speech(text: String, voice: String): ByteArray {
        val c = open("/api/v1/audio/speech", read = 60_000)
        try {
            c.requestMethod = "POST"
            c.doOutput = true
            c.setRequestProperty("Content-Type", "application/json")
            val body = JSONObject().put("input", text).put("voice", voice).put("response_format", "mp3")
            c.outputStream.use { it.write(body.toString().toByteArray()) }
            if (c.responseCode !in 200..299) throw HttpError(c.responseCode, errorText(c))
            return c.inputStream.use { it.readBytes() }
        } finally {
            c.disconnect()
        }
    }

    private fun get(path: String): String {
        val c = open(path, read = 15_000)
        try {
            if (c.responseCode !in 200..299) throw HttpError(c.responseCode, errorText(c))
            return c.inputStream.bufferedReader().use { it.readText() }
        } finally {
            c.disconnect()
        }
    }

    /** A picture on this server; throws when it isn't one, is too large, or isn't here by [deadline] (nanoTime). */
    fun picture(path: String, deadline: Long): ByteArray {
        fun left() = ((deadline - System.nanoTime()) / 1_000_000).toInt().also { if (it <= 0) throw IOException("too slow") }
        val c = open(path, read = left()).apply { connectTimeout = left() }
        try {
            if (c.responseCode != 200) throw HttpError(c.responseCode, "HTTP ${c.responseCode}")
            if (c.contentType?.startsWith("image/") != true) throw IOException("not a picture: ${c.contentType}")
            val out = ByteArrayOutputStream()
            val buffer = ByteArray(64 * 1024)
            c.inputStream.use { input ->
                while (true) {
                    left()
                    val n = input.read(buffer)
                    if (n < 0) break
                    out.write(buffer, 0, n)
                    if (out.size() > MAX_PICTURE_BYTES) throw IOException("too large")
                }
            }
            return out.toByteArray()
        } finally {
            c.disconnect()
        }
    }

    private fun open(path: String, read: Int): HttpURLConnection {
        val url = server + path
        return (URL(url).openConnection() as HttpURLConnection).apply {
            connectTimeout = 10_000
            readTimeout = read
            instanceFollowRedirects = false
            useCaches = false
            CookieManager.getInstance().getCookie(url)?.let { setRequestProperty("Cookie", it) }
        }
    }

    private fun errorText(c: HttpURLConnection): String {
        val raw = try { c.errorStream?.bufferedReader()?.use { it.readText() } } catch (_: Exception) { null }.orEmpty()
        val msg = try { JSONObject(raw).optString("error") } catch (_: Exception) { "" }
        return msg.ifEmpty { "HTTP ${c.responseCode}" }
    }

    /** Server-sent events: calls [handle] with each event's name and data until it returns false. */
    private fun sse(r: BufferedReader, cancel: Cancel, handle: (String, String) -> Boolean) {
        var event = "message"
        val data = StringBuilder()
        while (!cancel.cancelled) {
            val line = r.readLine() ?: return
            when {
                line.isEmpty() -> {
                    if (data.isNotEmpty()) {
                        if (!handle(event, data.toString())) return
                    }
                    event = "message"
                    data.setLength(0)
                }
                line.startsWith(":") -> {}
                line.startsWith("event:") -> event = line.substring(6).trim()
                line.startsWith("data:") -> {
                    if (data.isNotEmpty()) data.append('\n')
                    data.append(line.substring(5).removePrefix(" "))
                }
            }
        }
    }

    private fun enc(s: String) = URLEncoder.encode(s, "UTF-8")
}
