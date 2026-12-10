package com.bawthub.app

import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.media.AudioManager
import android.os.BatteryManager
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.os.PowerManager
import android.os.SystemClock
import org.json.JSONObject
import java.io.File

/**
 * Heat diagnostics while the app is in the foreground (or a call is up): every 30 s during a
 * call, audio playback or the assistant sheet, every 60 s otherwise, one
 * `[perf]` line in the server's client log with the app's CPU (percent of one
 * core, from /proc/self/stat), Android's thermal status and headroom, and the
 * battery temperature. The web view's renderer runs in an isolated process
 * whose stats the app can't read, so it isn't included.
 */
object PerfLog {
    private const val BUSY_MS = 30_000L
    private const val IDLE_MS = 60_000L

    private val main = Handler(Looper.getMainLooper())
    private var app: Context? = null
    private var lastCpuTicks = -1L
    private var lastAt = 0L
    private var visible = false

    private val tick = object : Runnable {
        override fun run() {
            val busy = sample()
            // Off screen it stops, except during a call.
            if (visible || CallController.isActive) main.postDelayed(this, if (busy) BUSY_MS else IDLE_MS)
        }
    }

    fun foreground(context: Context) {
        app = context.applicationContext
        visible = true
        main.removeCallbacks(tick)
        lastCpuTicks = cpuTicks()
        lastAt = SystemClock.elapsedRealtime()
        main.postDelayed(tick, BUSY_MS)
    }

    fun background() {
        visible = false
    }

    /** Logs one line; returns whether something busy (call, audio, sheet) was going on. */
    private fun sample(): Boolean {
        val context = app ?: return false
        val audio = context.getSystemService(Context.AUDIO_SERVICE) as AudioManager
        val call = CallController.isActive
        val sheet = AssistActivity.current != null
        val playing = audio.isMusicActive
        val fields = JSONObject()
            .put("call", call)
            .put("sheet", sheet)
            .put("audio", playing)
        val ticks = cpuTicks()
        val now = SystemClock.elapsedRealtime()
        if (ticks >= 0 && lastCpuTicks >= 0 && now > lastAt) {
            // Clock ticks are 100 a second on Android: percent = ticks * 1000 / ms.
            val cpu = (ticks - lastCpuTicks) * 1000.0 / (now - lastAt)
            fields.put("appCpuPct", Math.round(cpu * 10) / 10.0)
        }
        lastCpuTicks = ticks
        lastAt = now
        val power = context.getSystemService(Context.POWER_SERVICE) as PowerManager
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) fields.put("thermal", power.currentThermalStatus)
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            val headroom = power.getThermalHeadroom(0)
            if (!headroom.isNaN()) fields.put("headroom", Math.round(headroom * 100) / 100.0)
        }
        context.registerReceiver(null, IntentFilter(Intent.ACTION_BATTERY_CHANGED))?.let {
            val t = it.getIntExtra(BatteryManager.EXTRA_TEMPERATURE, Int.MIN_VALUE)
            if (t != Int.MIN_VALUE) fields.put("batteryC", t / 10.0)
            fields.put("charging", it.getIntExtra(BatteryManager.EXTRA_PLUGGED, 0) != 0)
        }
        CallAudioCheck.log("sample", fields, "[perf]")
        return call || sheet || playing
    }

    /** utime + stime of this process, in clock ticks; -1 if unreadable. */
    private fun cpuTicks(): Long = try {
        val stat = File("/proc/self/stat").readText()
        // Fields after the ")" that closes the process name; utime and stime are 14 and 15.
        val rest = stat.substring(stat.lastIndexOf(')') + 2).split(' ')
        rest[11].toLong() + rest[12].toLong()
    } catch (e: Exception) {
        -1L
    }
}
