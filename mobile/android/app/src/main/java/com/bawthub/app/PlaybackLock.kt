package com.bawthub.app

/**
 * One spoken reply at a time across the whole app. The main app and the
 * assistant sheet each run their own web view, and both hear the bot's voice
 * stream, so without this one reply played twice, on top of itself.
 *
 * Every surface takes the lock before playing a reply:
 * - the same reply (turn id) already played elsewhere is refused;
 * - a call holds it for its whole length, and replies outside it are refused;
 * - the main app is refused while it is off screen (covered by the sheet,
 *   another app or the home screen);
 * - otherwise the new reply wins and the surface playing before it is told to stop.
 * Stop on any surface silences them all.
 */
object PlaybackLock {
    const val MAIN = "main"
    const val ASSIST = "assist"
    const val CALL = "call"

    /** Recent replies, so a late duplicate of one is still refused. */
    private const val REMEMBER = 32

    @Volatile var mainVisible = false

    private var owner: String? = null
    private val played = LinkedHashMap<String, String>()

    @Synchronized
    fun acquire(surface: String, turnId: String?): Boolean {
        if (owner == CALL && surface != CALL) return false
        if (surface == MAIN && !mainVisible) return false
        if (turnId != null) {
            val by = played[turnId]
            if (by != null && by != surface) return false
            played[turnId] = surface
            while (played.size > REMEMBER) played.remove(played.keys.first())
        }
        val previous = owner
        owner = surface
        if (previous != null && previous != surface) revoke(previous)
        return true
    }

    @Synchronized
    fun release(surface: String) {
        if (owner == surface) owner = null
    }

    @Synchronized
    fun stopAll() {
        val previous = owner
        owner = null
        // Both pages: one may be mid-reply without having asked yet.
        revoke(MAIN)
        revoke(ASSIST)
        if (previous == CALL) owner = CALL
    }

    private fun revoke(surface: String) {
        when (surface) {
            MAIN -> ShellPlugin.instance?.emitPlaybackRevoked()
            ASSIST -> ShellPlugin.assistInstance?.emitPlaybackRevoked()
        }
    }
}
