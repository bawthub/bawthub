package com.bawthub.app

import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertThrows
import org.junit.Test
import java.net.InetAddress
import java.net.ServerSocket
import kotlin.concurrent.thread

class PageFetchTest {
    /** Answers each request with [reply] for its path, and keeps the cookie it came with. */
    private class Server(val reply: (String) -> String) {
        private val socket = ServerSocket(0, 5, InetAddress.getByName("127.0.0.1"))
        val url = "http://127.0.0.1:${socket.localPort}"
        val cookies = java.util.Collections.synchronizedList(mutableListOf<String?>())

        init {
            thread(isDaemon = true) {
                try {
                    while (true) socket.accept().use { c ->
                        val lines = c.getInputStream().bufferedReader().let { r -> generateSequence { r.readLine()?.ifEmpty { null } }.toList() }
                        cookies += lines.firstOrNull { it.startsWith("Cookie:", true) }?.substringAfter(':')?.trim()
                        c.getOutputStream().write(reply(lines.first().split(' ')[1]).toByteArray())
                    }
                } catch (_: java.io.IOException) { /* closed */ }
            }
        }

        fun close() = socket.close()
    }

    private val file = "HTTP/1.1 200 OK\r\nContent-Length: 5\r\nConnection: close\r\n\r\nnotes"
    private fun to(url: String) = "HTTP/1.1 302 Found\r\nLocation: $url\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"

    private val other = Server { file }
    private val home = Server { path ->
        when (path) {
            "/away" -> to("${other.url}/a")
            "/moved" -> to("/a")
            "/loop" -> to("/loop")
            "/gone" -> "HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"
            else -> file
        }
    }
    private val jar = { url: String -> if (url.startsWith(home.url)) "session=1" else null }

    @After fun close() { home.close(); other.close() }

    private fun read(path: String, allow: (String) -> Boolean = { true }) =
        PageFetch.open(home.url + path, jar, allow).inputStream.use { it.readBytes().decodeToString() }

    @Test fun `a redirect on the same server keeps the sign-in`() {
        assertEquals("notes", read("/moved"))
        assertEquals(listOf<String?>("session=1", "session=1"), home.cookies.toList())
    }

    @Test fun `a redirect to another site never carries the sign-in`() {
        assertEquals("notes", read("/away"))
        assertEquals(listOf<String?>(null), other.cookies.toList())
    }

    @Test fun `a download is refused before another site is asked`() {
        assertThrows(IllegalStateException::class.java) { read("/away") { Downloads.sameServer(it, home.url) } }
        assertEquals(0, other.cookies.size)
    }

    @Test fun `errors and endless redirects fail`() {
        assertThrows(IllegalStateException::class.java) { read("/gone") }
        assertThrows(IllegalStateException::class.java) { read("/loop") }
    }
}
