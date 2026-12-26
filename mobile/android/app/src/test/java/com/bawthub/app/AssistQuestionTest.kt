package com.bawthub.app

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class AssistQuestionTest {
    private val question = AssistQuestion().apply { start(0) }

    /** TASK-4166: the times are from the phone's own log of the message that was cut off. */
    @Test fun `the recognizer giving up on a phrase does not end the question`() {
        question.partial("can you put together a report for me and playground", 9_640)
        question.partial("can you put together a report for me and playground for", 9_880)
        question.phraseEnded("can you put together a report for me and playground for", 10_319)
        assertFalse(question.isOver(10_319))
        assertFalse(question.isOver(13_000))

        question.partial("what you did", 13_200)
        question.phraseEnded("what you did after the audit.", 15_000)
        assertEquals("can you put together a report for me and playground for what you did after the audit.", question.text)
        assertFalse(question.isOver(16_100))
        assertTrue(question.isOver(16_200))
    }

    @Test fun `how long to wait follows the last words`() {
        assertEquals(AssistQuestion.SENTENCE_MS, AssistQuestion.quietNeeded("What time is it?"))
        assertEquals(AssistQuestion.PAUSE_MS, AssistQuestion.quietNeeded("what time is it now"))
        assertEquals(AssistQuestion.PAUSE_MS, AssistQuestion.quietNeeded("I."))
        for (unfinished in listOf("a report for", "turn off The", "well,", "hang on...", "I think it’s", "um")) {
            assertEquals(unfinished, AssistQuestion.UNFINISHED_MS, AssistQuestion.quietNeeded(unfinished))
        }
    }

    @Test fun `the tidied wording of the same words does not restart the wait`() {
        question.partial("what time is it", 1_000)
        question.phraseEnded("What time is it?", 1_450)
        assertFalse(question.isOver(2_199))
        assertTrue(question.isOver(2_200))
    }

    @Test fun `a voice starting again holds the question open once, noise does not keep it open`() {
        question.phraseEnded("turn on the lights", 1_000)
        question.voiceStarted(2_500)
        question.voiceStarted(4_000)
        assertFalse(question.isOver(4_400))
        assertTrue(question.isOver(4_500))
    }

    @Test fun `a phrase that ends without a result keeps its live words`() {
        question.partial("turn on the lights", 1_000)
        assertFalse(question.settled)
        question.phraseEnded(null, 1_500)
        assertTrue(question.settled)
        assertEquals("turn on the lights", question.text)
    }

    @Test fun `silence from the start gives up, and a new question starts empty`() {
        assertFalse(question.isOver(7_900))
        assertTrue(question.isOver(8_000))
        question.partial("hello", 100)
        question.start(20_000)
        assertEquals("", question.text)
        assertFalse(question.isOver(20_100))
    }
}
