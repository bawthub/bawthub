package com.bawthub.app

import org.junit.Assert.assertEquals
import org.junit.Test

class RingServiceTest {
    private val now = 1_000_000L

    @Test fun `a ring lasts until its time, and one that arrives late doesn't ring`() {
        assertEquals(30_000L, RingService.ringFor(now + 30_000, now))
        assertEquals(0L, RingService.ringFor(now, now))
        assertEquals(0L, RingService.ringFor(now - 60_000, now))
    }

    @Test fun `a phone whose clock is behind still stops ringing`() {
        assertEquals(RingService.MAX_RING_MS, RingService.ringFor(now + 3_600_000, now))
    }
}
