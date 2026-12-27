package com.bawthub.app

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class SpeechTextTest {
    /** Everything spoken for [text] arriving [step] characters at a time. */
    private fun spoken(text: String, step: Int = 7): List<String> {
        val speech = SpeechText()
        return text.chunked(step).flatMap(speech::add) + listOfNotNull(speech.flush())
    }

    @Test fun `the first sentence goes as soon as it is complete`() {
        val speech = SpeechText()
        assertEquals(emptyList<String>(), speech.add("Yes."))
        assertEquals(listOf("Yes."), speech.add(" It"))
    }

    @Test fun `later short sentences wait and go together`() {
        assertEquals(
            listOf("Yes.", "One. Two. Three and then a good deal more after that.", "Bye."),
            spoken("Yes. One. Two. Three and then a good deal more after that. Bye."),
        )
    }

    @Test fun `markdown and links are read as a person would, and code is skipped`() {
        assertEquals(
            listOf("Plan", "Open the guide and run make now."),
            spoken("## Plan\n- Open [the guide](https://example.test/a) and **run** `make` now.\n```sh\nrm things\n```\n"),
        )
        assertEquals(emptyList<String>(), spoken("---\n\n"))
    }

    @Test fun `a number's point does not end a sentence`() {
        assertEquals(listOf("It is step 3. Then stop."), spoken("It is step 3. Then stop. "))
    }

    @Test fun `text with no sentence end is cut at a space, losing nothing`() {
        val words = List(120) { "word$it" }
        val parts = spoken(words.joinToString(" "))
        assertTrue(parts.all { it.length <= 241 })
        assertEquals(words, parts.joinToString(" ").split(" "))
    }

    @Test fun `nothing is left to say after the end`() {
        val speech = SpeechText()
        speech.add("Hello")
        assertEquals("Hello", speech.flush())
        assertNull(speech.flush())
    }
}
