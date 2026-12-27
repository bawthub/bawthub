package com.bawthub.app

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class DeepLinkTest {
    @Test fun `a link opens a bot's chat, thread or avatar`() {
        for (path in listOf("/chat/sample", "/chat/sample/", "/chat/sample/thread-1", "/avatar/sample")) {
            assertTrue(path, DeepLink.allows(path))
        }
    }

    @Test fun `it opens nothing else on the server`() {
        for (path in listOf(
            "/", "/chat", "/tools/settings", "/chat/..", "/chat/./x", "/chat/a/..", "/chat/a..b", "/chat/%2e%2e/tools",
            "/avatar/a/b", "/chat/a/b/c", "//chat/sample", "/chat/sample?x=1", "/chat/sample\n",
        )) assertFalse(path, DeepLink.allows(path))
    }
}
