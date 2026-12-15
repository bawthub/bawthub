package com.bawthub.app

/**
 * TASK-3105: which words of one utterance to keep. Pure (no Android), so the
 * rule reads on its own. Google's recognizer sometimes "resets" mid-utterance:
 * a partial or the final result arrives without the first words it showed a
 * moment earlier (seen on a Galaxy Fold: partials grew to 9 words, the final
 * had the last 7). Words compare case- and punctuation-blind, since the final
 * is formatted and partials aren't.
 *
 * Rule (composer dictation only; the assistant sheet keeps the final as is):
 * - [choose]: keep the final, but when its first words pick up the fullest
 *   partial part-way through and agree with it word for word from there (the
 *   recognizer chopped the head), put the partial's leading words back in
 *   front of the formatted final. Any other difference (a correction, an
 *   interior deletion) keeps the final. No final (error 7): the fullest partial.
 * - [restoreHead]: a later partial with fewer words whose first word sits
 *   further into the fullest partial, and which from there agrees word for
 *   word with it, gets the fullest partial's earlier words put back in front.
 *
 * Failure mode: a final that correctly drops a false start at the very front
 * gets it back (unformatted). A final that both chops the head and corrects a
 * word keeps the final, so the head is still lost.
 */
object DictationPick {
    fun words(text: String?): List<String> =
        text?.trim()?.split(Regex("\\s+"))?.filter { it.isNotEmpty() }.orEmpty()

    private fun norm(word: String): String = word.lowercase().filter { it.isLetterOrDigit() }

    private fun normWords(text: String?): List<String> = words(text).map(::norm).filter { it.isNotEmpty() }

    /** The utterance's words to commit: [final] (null if none) or [fullest] partial. */
    fun choose(final: String?, fullest: String?): String? {
        val f = final?.trim().orEmpty()
        val p = fullest?.trim().orEmpty()
        if (f.isEmpty()) return p.ifEmpty { null }
        if (p.isEmpty()) return f
        return restoreHead(p, f, throughEnd = true)
    }

    /**
     * [latest] (a partial, or the formatted final), with the head it dropped
     * from [fullest] put back: [latest]'s first words must match [fullest]
     * from some later word onward, word for word to [fullest]'s end (or to
     * [latest]'s end), for at least two words. [latest] may run past [fullest].
     * [throughEnd] (the final): the match must reach [fullest]'s last word.
     */
    fun restoreHead(fullest: String?, latest: String, throughEnd: Boolean = false): String {
        val fullRaw = words(fullest)
        val late = normWords(latest)
        val full = fullRaw.map(::norm)
        if (late.isEmpty() || full.isEmpty() || full.any { it.isEmpty() }) return latest
        if (full[0] == late[0]) return latest // same start: nothing dropped from the front
        for (k in 1 until full.size) {
            val overlap = minOf(late.size, full.size - k)
            if (overlap < 2) break
            if (throughEnd && overlap < full.size - k) continue
            if (full.subList(k, k + overlap) == late.subList(0, overlap)) {
                return (fullRaw.subList(0, k) + words(latest)).joinToString(" ")
            }
        }
        return latest
    }
}
