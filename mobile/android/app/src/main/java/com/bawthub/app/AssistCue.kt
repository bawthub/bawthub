package com.bawthub.app

import android.content.Context
import android.media.AudioAttributes
import android.media.AudioManager
import android.media.MediaPlayer

/**
 * TASK-4166: tells the speaker, without looking, that the assistant sheet has
 * stopped listening. The call's own sounds (frontend/public/sounds/call, played
 * as in earcons.ts), or a vibration on vibrate, where Android also mutes the
 * recognizer's tones.
 */
class AssistCue(private val context: Context) {
    private var player: MediaPlayer? = null

    /** The question is over and on its way. */
    fun sent() = play(R.raw.call_working, longArrayOf(0, 60))

    /** Listening ended with nothing to send. */
    fun failed() = play(R.raw.call_failed, longArrayOf(0, 160, 110, 160))

    /** The bot's voice, a new question or closing the sheet cuts the sound off. */
    fun stop() {
        player?.release()
        player = null
    }

    private fun play(sound: Int, pattern: LongArray) {
        stop()
        when (SoundMode.chimeOutput(context)) {
            "haptic" -> Haptics.play(context, pattern)
            "sound" -> {
                val attributes = AudioAttributes.Builder()
                    .setUsage(AudioAttributes.USAGE_ASSISTANT)
                    .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
                    .build()
                player = MediaPlayer.create(context, sound, attributes, AudioManager.AUDIO_SESSION_ID_GENERATE)?.apply {
                    setVolume(LEVEL, LEVEL)
                    setOnCompletionListener { if (player === it) stop() }
                    start()
                }
            }
        }
    }

    private companion object {
        /** The files are stored 20 dB up; this is the level they were made for. */
        const val LEVEL = 0.1f
    }
}
