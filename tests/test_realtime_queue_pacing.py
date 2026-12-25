"""Reply audio is released ahead of playback, by the session's lead."""

import asyncio
from collections.abc import Callable

from bawthub.tts.realtime_queue import RealtimeQueue


def _drain(get_time: Callable[[], float], items: list[float]):
    sleeps: list[float] = []
    real_sleep = asyncio.sleep

    async def fake_sleep(delta: float) -> None:
        sleeps.append(delta)
        await real_sleep(0)

    async def run():
        q: RealtimeQueue[int] = RealtimeQueue(get_time=get_time)
        for i, t in enumerate(items):
            q.put(i, t)
        q.start_if_not_started()
        asyncio.sleep = fake_sleep
        try:
            return [item async for item in q]
        finally:
            asyncio.sleep = real_sleep

    out = asyncio.run(run())
    return out, sleeps


def test_frozen_clock_waits_only_inter_item_gap():
    # Input audio stopped: the external clock never advances.
    frames = [i * 0.08 for i in range(20)]
    out, sleeps = _drain(lambda: 4.32, frames)
    assert [t for t, _ in out] == frames
    # Total wait is the stream's duration, not the sum of every offset.
    assert abs(sum(sleeps) - frames[-1]) < 1e-9
    assert max(sleeps) <= 0.08 + 1e-9


def test_advancing_clock_releases_due_items_without_sleeping():
    now = [0.0]

    def clock():
        now[0] += 1.0
        return now[0]

    out, sleeps = _drain(clock, [0.1, 0.2, 0.3])
    assert len(out) == 3
    assert sleeps == []


def test_a_lead_releases_audio_that_far_before_it_plays():
    now = [100.0]
    q: RealtimeQueue[int] = RealtimeQueue(get_time=lambda: now[0], lead_s=5.0)
    q.start_if_not_started()
    for i in range(100):
        q.put(i, i * 0.08)
    # Up to 5 s waits on the phone, so a stall that long leaves no gap.
    assert len(list(q.get_nowait())) == 63
    assert abs((q.seconds_until_next() or 0) - 0.04) < 1e-6
    now[0] += 1.0
    assert len(list(q.get_nowait())) == 13
