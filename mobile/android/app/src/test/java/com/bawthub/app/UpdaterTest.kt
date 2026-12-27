package com.bawthub.app

import com.bawthub.app.Updater.Answer
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class UpdaterTest {
    private val offer = Answer.Offer(58, "1.0.53", emptyList())
    private val failed = Answer.Failed("no answer")

    private fun pick(current: Answer, main: Answer) =
        Updater.pick(listOf("current", "main")) { if (it == "current") current else main }

    @Test fun `the server the app is on goes first, and main isn't asked when it has an app`() {
        val asked = mutableListOf<String>()
        assertEquals("current" to offer, Updater.pick(listOf("current", "main")) { asked += it; offer })
        assertEquals(listOf("current"), asked)
    }

    @Test fun `main's app is used whenever the current server gives none`() {
        for (answer in listOf(Answer.NoApp, Answer.SignedOut, failed)) assertEquals("main" to offer, pick(answer, offer))
    }

    @Test fun `with no app from either, the current server's problem is the one to tell`() {
        assertEquals("current" to Answer.SignedOut, pick(Answer.SignedOut, Answer.SignedOut))
        assertEquals("current" to failed, pick(failed, Answer.SignedOut))
        assertEquals("main" to Answer.SignedOut, pick(Answer.NoApp, Answer.SignedOut))
        assertEquals("main" to Answer.NoApp, pick(Answer.NoApp, Answer.NoApp))
    }

    @Test fun `only a newer app is an update, and up to date names the phone's own version`() {
        assertEquals(null, Updater.upToDate(offered = 61, installed = 58, installedName = "1.0.53"))
        for (offered in listOf(58L, 35L)) {
            assertEquals("The app is up to date (1.0.53).", Updater.upToDate(offered, installed = 58, installedName = "1.0.53"))
        }
    }

    @Test fun `a sign-in proxy's redirect means signed out`() {
        for (status in listOf(301, 302, 303, 307, 401, 403)) assertTrue(isSignedOut(status))
        for (status in listOf(200, 404, 500, 502)) assertFalse(isSignedOut(status))
    }
}
