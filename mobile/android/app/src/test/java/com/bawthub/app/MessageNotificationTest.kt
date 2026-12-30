package com.bawthub.app

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class MessageNotificationTest {
    @Test fun `only a path on the server is loaded or opened`() {
        for (path in listOf("/", "/chat/sample?message=m1", "/api/chat/uploads/abc/preview")) {
            assertEquals(path, MessageNotification.appPath(path))
        }
        for (path in listOf(null, "", "chat/sample", "//evil.example/x", "/\\evil.example", "https://evil.example/x", "/a b", "/a\\b", "/a\n")) {
            assertNull(path, MessageNotification.appPath(path))
        }
    }

    @Test fun `a picture is shrunk to fit and keeps its shape`() {
        assertEquals(300 to 400, MessageNotification.fit(900, 1200, 600, 400))
        assertEquals(600 to 200, MessageNotification.fit(1200, 400, 600, 400))
        assertEquals(100 to 80, MessageNotification.fit(100, 80, 600, 400))
    }

    @Test fun `the sender's bot is the one whose chat it opens`() {
        assertEquals("sample", MessageNotification.botIn("/chat/sample?message=m1"))
        assertEquals("sample", MessageNotification.botIn("/chat/sample/thread-1"))
        assertNull(MessageNotification.botIn("/tasks/tasks"))
        assertNull(MessageNotification.botIn("/chat/"))
    }

    @Test fun `a notification is seen in its own bot's chat only`() {
        val shown = setOf("sample", "second")
        for (url in listOf("/chat/sample", "/chat/sample?message=m1", "/chat/second?approval=a1", "/")) {
            assertTrue(url, MessageNotification.seenIn(url, shown))
        }
        for (url in listOf("/chat/other", "/chat/sample-2", "/tasks/tasks/TASK-1")) {
            assertFalse(url, MessageNotification.seenIn(url, shown))
        }
        assertFalse(MessageNotification.seenIn("/chat/sample", emptySet()))
    }

    @Test fun `an approval's notification is found by its approval`() {
        assertEquals("mcp:a 1", MessageNotification.approvalIn("/chat/sample?approval=mcp%3Aa%201"))
        assertEquals("a1", MessageNotification.approvalIn("/chat/sample?x=1&approval=a1#end"))
        assertNull(MessageNotification.approvalIn("/chat/sample?message=m1"))
    }
}
