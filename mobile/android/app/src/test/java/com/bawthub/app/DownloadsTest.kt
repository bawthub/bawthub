package com.bawthub.app

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File
import java.util.concurrent.Callable
import java.util.concurrent.Executors
import kotlin.io.path.createTempDirectory

class DownloadsTest {
    @Test fun `a file keeps its name, without folders or refused characters`() {
        assertEquals("report 2.pdf", Downloads.safeName("report 2.pdf"))
        assertEquals("Größe – 写真.png", Downloads.safeName("Größe – 写真.png"))
        assertEquals("_.._etc_passwd", Downloads.safeName("../../etc/passwd"))
        assertEquals("a_b_c.txt", Downloads.safeName("a:b?c.txt"))
        assertEquals("env", Downloads.safeName(".env"))
        assertEquals("download", Downloads.safeName(null))
        assertEquals("download", Downloads.safeName(" .. "))
    }

    @Test fun `a long name is cut before its extension`() {
        val name = Downloads.safeName("写".repeat(300) + ".html")
        assertTrue(name.endsWith(".html"))
        assertTrue(name.toByteArray().size <= 200)
        val wide = Downloads.safeName("写".repeat(80) + "." + "写".repeat(10))
        assertTrue(wide.endsWith("." + "写".repeat(10)))
        assertTrue(wide.toByteArray().size <= 200)
        assertEquals("😀".repeat(49) + ".txt", Downloads.safeName("😀".repeat(90) + ".txt"))
    }

    @Test fun `only the app's own server is fetched from`() {
        val server = "https://hub.example.com"
        assertTrue(Downloads.sameServer("https://hub.example.com/api/a?download=1", server))
        assertTrue(Downloads.sameServer("https://HUB.example.com:443/a", server))
        for (url in listOf(
            "https://hub.example.com.evil.example/a", "http://hub.example.com/a", "https://hub.example.com:8443/a",
            "https://hub.example.com@evil.example/a", "file:///data/a", "content://x/a", "not a url",
        )) assertFalse(url, Downloads.sameServer(url, server))
    }

    @Test fun `a taken name is numbered`() {
        val dir = createTempDirectory().toFile()
        File(dir, "a.txt").writeText("mine")
        assertEquals("a (1).txt", Downloads.reserve(dir, "a.txt").name)
        assertEquals("a (2).txt", Downloads.reserve(dir, "a.txt").name)
        assertEquals("mine", File(dir, "a.txt").readText())
        dir.deleteRecursively()
    }

    @Test fun `downloads of the same name at the same moment get their own files`() {
        val dir = createTempDirectory().toFile()
        val pool = Executors.newFixedThreadPool(16)
        val names = pool.invokeAll(List(200) { Callable { Downloads.reserve(dir, "a.txt").name } }).map { it.get() }
        pool.shutdown()
        assertEquals(200, names.toSet().size)
        dir.deleteRecursively()
    }
}
