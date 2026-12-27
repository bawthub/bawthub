package com.bawthub.app

import android.webkit.CookieManager
import java.net.HttpURLConnection
import java.net.URL

/**
 * Fetches a file the page shows or links to, with the page's sign-in. Redirects
 * are followed here, one at a time: a cookie header set on the connection would
 * be sent along to whatever site a redirect names. Each address gets only the
 * cookies the web view holds for it. Blocking: call from a background thread.
 */
object PageFetch {
    private const val MAX_REDIRECTS = 5

    /** A successful response to read and disconnect; throws when it fails or [allow] refuses an address. */
    fun open(
        url: String,
        cookies: (String) -> String? = { CookieManager.getInstance().getCookie(it) },
        allow: (String) -> Boolean = { true },
    ): HttpURLConnection {
        var at = URL(url)
        repeat(MAX_REDIRECTS + 1) {
            if (at.protocol != "https" && at.protocol != "http" || !allow(at.toString())) error("Not a file of this server")
            val conn = at.openConnection() as HttpURLConnection
            try {
                conn.instanceFollowRedirects = false
                conn.connectTimeout = 15_000
                conn.readTimeout = 30_000
                cookies(at.toString())?.let { conn.setRequestProperty("Cookie", it) }
                val code = conn.responseCode
                if (code in 200..299) return conn
                val next = conn.getHeaderField("Location")
                if (code !in setOf(301, 302, 303, 307, 308) || next == null) error("HTTP $code")
                at = URL(at, next)
            } catch (e: Exception) {
                conn.disconnect()
                throw e
            }
            conn.disconnect()
        }
        error("Too many redirects")
    }
}
