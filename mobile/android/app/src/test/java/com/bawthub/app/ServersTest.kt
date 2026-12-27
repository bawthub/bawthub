package com.bawthub.app

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class ServersTest {
    private fun answers(status: Int, type: String? = null, location: String? = null) =
        Servers.answersLikeBawtHub("bawthub.example.com", status, type, location)

    @Test
    fun `a health answer is BawtHub`() = assertTrue(answers(200, "application/json; charset=UTF-8"))

    @Test
    fun `another site is not`() {
        assertFalse(answers(404, "text/html"))
        assertFalse(answers(200, "text/html; charset=utf-8"))
        assertFalse(answers(200))
        assertFalse(answers(301, location = "https://www.bawthub.example.com/api/health"))
        assertFalse(answers(302, location = "https://parked.example.net/"))
    }

    @Test
    fun `a sign-in proxy in front of it may be`() {
        assertTrue(answers(302, location = "/login?next=%2Fapi%2Fhealth"))
        assertTrue(answers(302, location = "https://auth.example.com/?rd=https%3A%2F%2Fbawthub.example.com%2Fapi%2Fhealth"))
        assertTrue(answers(302, location = "https://team.example.net/access/login/bawthub.example.com?kid=1"))
        assertTrue(answers(401))
        assertTrue(answers(403, "text/html"))
    }

    @Test
    fun `a server that is down may be`() {
        assertTrue(answers(502, "text/html"))
        assertTrue(answers(302, location = "https://not a url"))
    }
}
