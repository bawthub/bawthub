package com.bawthub.app

import android.annotation.SuppressLint
import android.media.AudioFormat
import android.media.AudioRecord
import android.media.MediaRecorder
import android.media.audiofx.NoiseSuppressor

/**
 * The phone's own mic, read natively: AudioRecord on the VOICE_RECOGNITION
 * source, 24 kHz mono int16, in 80 ms frames. Unlike a web page's mic it never
 * puts Android in call mode, so media playback (car, earbuds, speaker) keeps
 * playing as media while it records (TASK-3382). Used by composer dictation
 * (TASK-3255) and the hands-free call (TASK-3383).
 */
class MicCapture(private val name: String) {
    @Volatile private var recording = false
    private var reader: Thread? = null

    val isRecording: Boolean get() = recording

    /**
     * Starts reading; [onFrame] gets each frame (buffer, length) on the reader
     * thread. Returns null on success, or the error kind ("permission", "busy").
     */
    @SuppressLint("MissingPermission") // Callers check RECORD_AUDIO first.
    fun start(onFrame: (ByteArray, Int) -> Unit): String? {
        if (recording) return null
        val min = AudioRecord.getMinBufferSize(SAMPLE_RATE, AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT)
        val record = try {
            AudioRecord(MediaRecorder.AudioSource.VOICE_RECOGNITION, SAMPLE_RATE, AudioFormat.CHANNEL_IN_MONO,
                AudioFormat.ENCODING_PCM_16BIT, maxOf(min, FRAME_BYTES * 4))
        } catch (e: Exception) {
            return "permission"
        }
        if (record.state != AudioRecord.STATE_INITIALIZED) {
            record.release()
            return "busy"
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
                    onFrame(frame, filled)
                }
            } finally {
                recording = false
                runCatching { record.stop() }
                suppressor?.release()
                record.release()
            }
        }.apply { name = this@MicCapture.name; start() }
        return null
    }

    fun stop() {
        recording = false
    }

    companion object {
        /** The server's STT rate (bawthub.constants.SAMPLE_RATE). */
        const val SAMPLE_RATE = 24000
        /** 80 ms, one STT frame. */
        const val FRAME_BYTES = 1920 * 2
    }
}
