package com.bawthub.app

/**
 * The words of one assistant question, and when it is over. Pure (no Android),
 * so the rule can be tested.
 *
 * Android's recognizer ends a phrase after half a second of quiet, whatever it
 * is asked for, and usually returns it without punctuation (TASK-4166). So its
 * phrase ends don't end the question: it goes on until the speaker has been
 * quiet for as long as the last words call for. Times are in ms.
 */
class AssistQuestion {
    /** Phrases the recognizer finished, and the live words of the current one. */
    private var finished = ""
    private var live = ""
    private var startedAt = 0L
    /** The last sign of the speaker: a new word, or a voice starting up again. */
    private var heardAt = 0L
    private var resumed = false

    val text: String get() = listOf(finished, live).filter { it.isNotEmpty() }.joinToString(" ")

    /** Every word so far belongs to a finished phrase: nothing more is coming for it. */
    val settled: Boolean get() = live.isEmpty()

    fun start(now: Long) {
        finished = ""
        live = ""
        startedAt = now
        heardAt = now
        resumed = false
    }

    /** The current phrase so far. */
    fun partial(words: String, now: Long) = change(now) { live = words.trim() }

    /** The current phrase ended as [words], or as its live words when the recognizer returned none. */
    fun phraseEnded(words: String?, now: Long) = change(now) {
        val phrase = words?.trim().orEmpty().ifEmpty { live }
        live = ""
        finished = listOf(finished, phrase).filter { it.isNotEmpty() }.joinToString(" ")
    }

    /**
     * A voice started again, about a second before its first word arrives.
     * Counts once until a word does, so background noise can't hold the question open.
     */
    fun voiceStarted(now: Long) {
        if (resumed) return
        resumed = true
        heardAt = now
    }

    fun isOver(now: Long): Boolean =
        if (text.isEmpty()) now - startedAt >= NO_WORDS_MS else now - heardAt >= quietNeeded(text)

    /** Only different words are news: the final wording adds capitals and punctuation to the same ones. */
    private fun change(now: Long, edit: () -> Unit) {
        val before = plain(text)
        edit()
        if (plain(text) == before) return
        heardAt = now
        resumed = false
    }

    companion object {
        /** Give up after this long without a word. */
        const val NO_WORDS_MS = 8_000L
        /** After a finished sentence. */
        const val SENTENCE_MS = 1_200L
        /** After anything else: the same patience as a call (MIN_SILENCE_INCOMPLETE_SEC). */
        const val PAUSE_MS = 2_000L
        /** After words that need more to follow. */
        const val UNFINISHED_MS = 4_000L

        /** Shorter than this, a full stop is as likely a breath as an ending (SHORT_TURN_WORDS). */
        private const val SHORT_WORDS = 3

        /** Words an English sentence rarely ends on. In other languages the ordinary pause applies. */
        private val UNFINISHED = setOf(
            "a", "an", "the", "my", "your", "our", "their", "his", "its", "this", "these", "those",
            "and", "or", "but", "so", "because", "if", "when", "while", "that", "which", "who", "where", "than", "whether",
            "for", "to", "of", "in", "on", "at", "by", "with", "from", "into", "about", "between", "as", "like",
            "is", "are", "was", "were", "be", "can", "could", "should", "would", "will", "i", "we", "i'm", "it's",
            "um", "uh", "also",
        )

        /** How long a speaker whose last words are [text] must be quiet before the question is over. */
        fun quietNeeded(text: String): Long {
            val words = text.trim().split(Regex("\\s+"))
            val last = words.last()
            return when {
                last.endsWith("...") || last.endsWith("…") || last.endsWith(",") -> UNFINISHED_MS
                last.last() in ".?!" -> if (words.size >= SHORT_WORDS) SENTENCE_MS else PAUSE_MS
                last.lowercase().replace('’', '\'') in UNFINISHED -> UNFINISHED_MS
                else -> PAUSE_MS
            }
        }

        private fun plain(text: String): String = text.lowercase().filter { it.isLetterOrDigit() }
    }
}
