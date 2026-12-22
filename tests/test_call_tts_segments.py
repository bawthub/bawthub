"""TASK-3666 — a call reply's words are spoken when its text pauses.

Moshi holds a session's last words until it sees more text or EOS. An agent's
call reply that pauses for tool calls must end its TTS segment so the words
already sent play out, and continue in a new segment afterwards.
"""

import asyncio
from typing import Any

import pytest

import bawthub.handler as handler_mod
from bawthub.handler import BawtHubHandler
from bawthub.llm.llm_utils import RECHUNK_IDLE_FLUSH_S
from bawthub.tts.base_provider import TTSAudioChunk, TTSWordTiming
from bawthub.tts.segmented import SEGMENT_IDLE_S, SegmentedTTS


class FakeSession:
    """A TTS session that speaks each sent word as 0.5 s of audio on EOS."""

    def __init__(self) -> None:
        self.sent: list[str] = []
        self.eos = asyncio.Event()
        self.closed = False

    async def send(self, text: str) -> None:
        assert not self.eos.is_set(), "text after EOS"
        self.sent.append(text)

    async def send_eos(self) -> None:
        self.eos.set()

    async def __aiter__(self):
        await self.eos.wait()
        t = 0.0
        for word in self.sent:
            yield TTSAudioChunk(pcm=[0.0] * 12000, sample_rate=24000)
            yield TTSWordTiming(text=word, start_s=t, stop_s=t + 0.5)
            t += 0.5

    async def __aexit__(self, *exc: Any) -> None:
        self.closed = True
        self.eos.set()  # closing ends playback, like a closed Moshi socket


@pytest.mark.asyncio
async def test_segments_play_in_order_with_reply_relative_timings():
    first = FakeSession()
    opened: list[FakeSession] = []

    async def open_next():
        opened.append(FakeSession())
        return opened[-1]

    tts = SegmentedTTS(first, open_next)  # type: ignore[arg-type]
    await tts.send("Adding")
    await tts.send(" chat.")
    assert await tts.end_segment()
    assert first.eos.is_set()
    assert not await tts.end_segment()  # nothing sent since
    await tts.send(" Done.")
    await tts.send_eos()

    assert first.sent == ["Adding", " chat."]
    assert [s.sent for s in opened] == [[" Done."]]
    words = [m async for m in tts if isinstance(m, TTSWordTiming)]
    assert [(w.text, w.stop_s) for w in words] == [
        ("Adding", 0.5),
        (" chat.", 1.0),
        (" Done.", 1.5),
    ]
    await tts.__aexit__(None, None, None)
    assert first.closed and opened[0].closed


@pytest.mark.asyncio
async def test_reply_end_between_segments_opens_nothing():
    first = FakeSession()

    async def open_next():
        raise AssertionError("no new segment without text")

    tts = SegmentedTTS(first, open_next)  # type: ignore[arg-type]
    await tts.send("Hi.")
    await tts.end_segment()
    await tts.send_eos()
    assert [m.text async for m in tts if isinstance(m, TTSWordTiming)] == ["Hi."]


class _Quest:
    def __init__(self, tts: Any) -> None:
        self.tts = tts

    async def get(self) -> Any:
        return self.tts


@pytest.mark.asyncio
async def test_call_reply_pausing_for_tools_speaks_what_it_said(
    monkeypatch: pytest.MonkeyPatch,
):
    resume = asyncio.Event()
    paused = asyncio.Event()

    class PausingLLM:
        def __init__(self, **_: Any) -> None:
            pass

        async def chat_completion(self, _messages: Any):
            # A short bubble (under the 40-char prebuffer), then tool calls.
            yield "Adding Snark's chat."
            paused.set()
            await resume.wait()
            yield " All done now."

    first = FakeSession()
    opened: list[FakeSession] = []

    async def open_next():
        opened.append(FakeSession())
        return opened[-1]

    tts = SegmentedTTS(first, open_next)  # type: ignore[arg-type]
    handler = BawtHubHandler()
    handler.chatbot.chat_history = [{"role": "user", "content": "hi"}]
    handler.turn_in_flight = True
    monkeypatch.setattr(handler_mod, "StatelessLLMStream", PausingLLM)
    # Must outlast the word chunker's idle release of the last word.
    monkeypatch.setattr(handler_mod, "SEGMENT_IDLE_S", RECHUNK_IDLE_FLUSH_S + 0.1)

    async def start_up_tts(_i: int, *, feedback: bool = False):
        return _Quest(tts)

    monkeypatch.setattr(handler, "start_up_tts", start_up_tts)

    turn = asyncio.create_task(
        handler._generate_response_task()  # pyright: ignore[reportPrivateUsage]
    )
    await paused.wait()
    # The words before the pause reach the speaker while the tools run.
    await asyncio.wait_for(first.eos.wait(), timeout=2)
    assert "".join(first.sent) == "Adding Snark's chat."

    resume.set()
    await turn
    assert len(opened) == 1
    assert "".join(opened[0].sent) == " All done now."
    assert opened[0].eos.is_set()


def test_segment_idle_outlasts_last_word_release():
    # Ending a segment before the chunker releases a sentence's last word
    # would split that word into the next segment.
    assert SEGMENT_IDLE_S > RECHUNK_IDLE_FLUSH_S


class FailingPlayback(FakeSession):
    """Speaks its first word, then the engine fails (quota, dropped socket)."""

    async def __aiter__(self):
        await self.eos.wait()
        yield TTSWordTiming(text=self.sent[0], start_s=0, stop_s=0.5)
        raise RuntimeError("speech engine failed")


class FailingSend(FakeSession):
    async def send(self, text: str) -> None:
        raise RuntimeError("socket gone")


@pytest.mark.asyncio
async def test_failed_segment_playback_still_plays_the_rest_of_the_reply():
    first = FailingPlayback()
    second = FakeSession()

    async def open_next():
        return second

    tts = SegmentedTTS(first, open_next)  # type: ignore[arg-type]
    await tts.send("One")
    await tts.send(" two.")
    await tts.end_segment()
    await tts.send(" Three.")
    await tts.send_eos()
    words = [m.text async for m in tts if isinstance(m, TTSWordTiming)]
    assert words == ["One", " Three."]
    assert first.closed


@pytest.mark.asyncio
async def test_failed_send_drops_that_segment_and_the_next_text_reopens():
    first = FailingSend()
    second = FakeSession()

    async def open_next():
        return second

    tts = SegmentedTTS(first, open_next)  # type: ignore[arg-type]
    await tts.send("Lost.")
    assert first.closed
    await tts.send(" Kept.")
    await tts.send_eos()
    words = [m.text async for m in tts if isinstance(m, TTSWordTiming)]
    assert words == [" Kept."]


@pytest.mark.asyncio
async def test_segment_that_cannot_open_is_skipped():
    first = FakeSession()
    attempts: list[int] = []

    async def open_next():
        attempts.append(1)
        raise RuntimeError("quota")

    tts = SegmentedTTS(first, open_next)  # type: ignore[arg-type]
    await tts.send("Hi.")
    await tts.end_segment()
    await tts.send(" More.")
    await tts.send_eos()
    assert [m.text async for m in tts if isinstance(m, TTSWordTiming)] == ["Hi."]
    assert attempts == [1]
