package com.bawthub.app

import android.content.Context
import android.media.AudioAttributes
import android.media.MediaPlayer
import android.os.Handler
import android.os.Looper
import java.io.File
import java.util.UUID
import java.util.concurrent.Executors
import java.util.concurrent.Future

/**
 * Speaks the assistant sheet's reply in the bot's voice while it streams:
 * finished sentences go to the server's speech endpoint one stretch at a time
 * (the next one is fetched while the current one plays) and play in order.
 * Main thread only, apart from the fetches.
 */
class AssistVoice(
    private val context: Context,
    private val client: AssistClient,
    private val voice: String,
    /** Speaking started (true), or it's over: the last stretch finished, or stop (false). */
    private val onSpeaking: (Boolean) -> Unit,
    private val onError: (String) -> Unit,
) {
    private val main = Handler(Looper.getMainLooper())
    private val fetcher = Executors.newSingleThreadExecutor()
    private val splitter = SpeechText()
    private val queue = ArrayDeque<Future<File?>>()
    private var player: MediaPlayer? = null
    private var ended = false
    private var stopped = false
    private var speaking = false
    private var done = false
    /** This reply's audio only: a cancelled download can't land on the next reply's. */
    private val dir = File(context.cacheDir, "assist-voice-${UUID.randomUUID()}").apply { mkdirs() }
    private var serial = 0

    /** More reply text. */
    fun add(delta: String) {
        if (stopped) return
        splitter.add(delta).forEach(::enqueue)
    }

    /** The reply is complete: speak what's left. */
    fun end() {
        if (stopped) return
        splitter.flush()?.let(::enqueue)
        ended = true
        maybeDone()
    }

    val busy: Boolean get() = !stopped && !done

    fun stop() {
        stopped = true
        queue.forEach { it.cancel(true) }
        queue.clear()
        player?.release()
        player = null
        fetcher.shutdownNow()
        dir.deleteRecursively()
        if (speaking) {
            speaking = false
            onSpeaking(false)
        }
    }

    private fun enqueue(text: String) {
        val n = serial++
        queue.addLast(fetcher.submit<File?> {
            val bytes = client.speech(text, voice)
            File(dir, "$n.mp3").apply { writeBytes(bytes) }
        })
        if (player == null) playNext()
    }

    private fun playNext() {
        if (stopped) return
        val next = queue.firstOrNull() ?: return maybeDone()
        if (!next.isDone) {
            // Still fetching: look again shortly (stops with the sheet).
            main.postDelayed({ if (player == null) playNext() }, 50)
            return
        }
        queue.removeFirst()
        val file = try { next.get() } catch (e: Exception) {
            onError("Couldn't play the reply in the bot's voice.")
            return playNext()
        } ?: return playNext()
        val p = MediaPlayer()
        player = p
        try {
            p.setAudioAttributes(
                AudioAttributes.Builder()
                    .setUsage(AudioAttributes.USAGE_ASSISTANT)
                    .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
                    .build(),
            )
            p.setDataSource(file.absolutePath)
            p.setOnCompletionListener {
                it.release()
                file.delete()
                if (player === it) player = null
                playNext()
            }
            p.setOnErrorListener { mp, _, _ ->
                mp.release()
                file.delete()
                if (player === mp) player = null
                playNext()
                true
            }
            p.prepare()
            p.start()
            if (!speaking) {
                speaking = true
                onSpeaking(true)
            }
        } catch (e: Exception) {
            p.release()
            file.delete()
            player = null
            playNext()
        }
    }

    /** Everything said (or nothing could be): tell the sheet once. */
    private fun maybeDone() {
        if (!ended || player != null || queue.isNotEmpty() || stopped || done) return
        done = true
        speaking = false
        onSpeaking(false)
        fetcher.shutdown()
        dir.deleteRecursively()
    }
}

/**
 * Reply text cut into stretches to speak: whole sentences, merged up to a
 * comfortable length, with markdown, code and links reduced to what a
 * person would read aloud.
 */
class SpeechText {
    private val pending = StringBuilder()
    private var inCode = false

    fun add(delta: String): List<String> {
        pending.append(delta)
        val out = mutableListOf<String>()
        while (true) {
            val cut = sentenceEnd() ?: break
            val piece = pending.substring(0, cut)
            pending.delete(0, cut)
            speakable(piece)?.let { out += it }
        }
        return merge(out)
    }

    /** The reply ended: whatever is left, short tail included. */
    fun flush(): String? {
        val rest = pending.toString()
        pending.setLength(0)
        val last = if (inCode) null else speakable(rest)
        val out = listOfNotNull(carry.takeIf { it.isNotEmpty() }, last).joinToString(" ")
        carry = ""
        return out.takeIf { it.isNotEmpty() }
    }

    private var carry = ""
    private var spokeFirst = false

    /**
     * Short sentences ride along with the next so speech doesn't stutter,
     * except the first: it goes as soon as it's complete, so the voice starts early.
     */
    private fun merge(pieces: List<String>): List<String> {
        val out = mutableListOf<String>()
        for (p in pieces) {
            val joined = if (carry.isEmpty()) p else "$carry $p"
            if (!spokeFirst) {
                spokeFirst = true
                out += joined
                carry = ""
            } else if (joined.length < MIN_CHARS) carry = joined
            else {
                out += joined
                carry = ""
            }
        }
        return out
    }

    /** Index just past the first complete sentence or line in [pending], or null. */
    private fun sentenceEnd(): Int? {
        val s = pending
        for (i in s.indices) {
            val ch = s[i]
            if (ch == '\n') return i + 1
            if ((ch == '.' || ch == '!' || ch == '?') && i + 1 < s.length && s[i + 1].isWhitespace()) {
                // "e.g. " or "3. " aren't sentence ends worth cutting at.
                if (ch == '.' && i > 0 && s[i - 1].isDigit()) continue
                return i + 2
            }
        }
        return if (s.length > MAX_CHARS) s.lastIndexOf(' ', MAX_CHARS).takeIf { it > 0 }?.plus(1) ?: MAX_CHARS else null
    }

    private fun speakable(raw: String): String? {
        var t = raw
        if (t.trimStart().startsWith("```")) {
            inCode = !inCode
            return null
        }
        if (inCode) return null
        t = t.replace(Regex("`([^`]*)`"), "$1")
            .replace(Regex("!?\\[([^\\]]*)]\\([^)]*\\)"), "$1")
            .replace(Regex("https?://\\S+"), "")
            .replace(Regex("^\\s{0,3}(#{1,6}|>|[-*+]|\\d+[.)])\\s+"), "")
            .replace(Regex("[*_~]{1,3}"), "")
            .replace(Regex("\\|"), " ")
            .replace(Regex("\\s+"), " ")
            .trim()
        return t.takeIf { it.any(Char::isLetterOrDigit) }
    }

    private companion object {
        const val MIN_CHARS = 40
        const val MAX_CHARS = 240
    }
}
