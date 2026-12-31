"""Heard-offset tracking for interrupted spoken replies (TASK-2992)."""

import asyncio

from bawthub.heard_cut import HeardTracker
from bawthub.llm.llm_utils import rechunk_to_words


async def _feed(tracker: HeardTracker, deltas: list[str]) -> list[str]:
    async def stream():
        for d in deltas:
            yield d

    words = []
    async for word in rechunk_to_words(tracker.capture(stream())):
        tracker.add_word(word)
        words.append(word)
    return words


def test_offsets_follow_raw_text_past_stripped_urls():
    raw = ["Hello  there, see ", "https://example.com/x ", "for more."]
    t = HeardTracker("m", "b", "u")
    words = asyncio.run(_feed(t, raw))
    text = "".join(raw)
    assert [text[:e] for e in t.word_ends][-1] == text
    assert text[: t.word_ends[words.index(" see")]] == "Hello  there, see"


def test_heard_offset_counts_only_played_words():
    t = HeardTracker("m", "b", "u")
    asyncio.run(_feed(t, ["one two three four"]))
    for i, w in enumerate(["one ", "two ", "three ", "four "]):
        t.add_timing(w, stop_s=0.5 * (i + 1))
    t.add_audio(2.0)
    # 0.9 s still queued: 1.1 s played, two words finished.
    assert "one two three four"[: t.heard_offset(0.9)] == "one two"
    assert t.heard_offset(2.0) == 0
    assert t.heard_offset(0.0) == len("one two three four")


def test_the_last_word_of_each_speech_session_ends_with_its_audio():
    # TASK-4833: Moshi times it a second or two past the audio.
    t = HeardTracker("m", "b", "u")
    asyncio.run(_feed(t, ["one two. three four."]))
    t.add_timing("one", stop_s=0.5)
    t.add_timing("two.", stop_s=2.6)
    t.add_audio(1.0)
    t.end_segment()
    assert t.heard_offset(0.2) == len("one")
    assert t.heard_offset(0.0) == len("one two.")
    t.add_timing("three", stop_s=1.5)
    t.add_timing("four.", stop_s=3.6)
    t.add_audio(1.0)
    t.end_segment()
    assert t.heard_offset(0.4) == len("one two. three")
    assert t.heard_offset(0.0) == len("one two. three four.")
