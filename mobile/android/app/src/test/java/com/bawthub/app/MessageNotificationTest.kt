package com.bawthub.app

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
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
}
