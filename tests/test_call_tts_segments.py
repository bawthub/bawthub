"""TASK-3666 — a call reply's words are spoken when its text pauses.

Moshi holds a session's last words until it sees more text or EOS. An agent's
call reply that pauses for tool calls must end its TTS segment so the words
already sent play out, and continue in a new segment afterwards.
"""

import asyncio
from types import SimpleNamespace
from typing import Any

import pytest

import bawthub.handler as handler_mod
from bawthub.exceptions import MissingServiceAtCapacity
from bawthub.handler import BawtHubHandler
from bawthub.llm.llm_utils import RECHUNK_IDLE_FLUSH_S
from bawthub.reply import Reply
from bawthub.tts import stream_line
from bawthub.tts.base_provider import TTSAudioChunk, TTSWordTiming
from bawthub.tts.segmented import (
    SEGMENT_IDLE_S,
    SENTENCE_IDLE_S,
    SegmentedTTS,
    segment_idle_s,
)
from bawthub.tts.settings.store import MemoryRepository, TtsSettingsStore, set_store
from tests.call_reply import start_reply


@pytest.fixture(autouse=True)
def memory_settings():
    """These tests time retries; looking for a database would eat into that."""
    set_store(TtsSettingsStore(MemoryRepository()))
    yield
    set_store(None)


class FakeSession:
    """A TTS session that speaks each sent word as 0.5 s of audio on EOS."""

    def __init__(self) -> None:
        self.sent: list[str] = []
        self.eos = asyncio.Event()
        self.closed = False

    async def send(self, text: str) -> None:
        assert not self.eos.is_set(), "text after EOS"
        self.sent.append(text)

    def follow(self, previous: object) -> None:
        pass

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
    monkeypatch.setattr(handler_mod, "StatelessLLMStream", PausingLLM)

    async def start_up_tts(_reply: Reply):
        return _Quest(tts)

    monkeypatch.setattr(handler, "start_up_tts", start_up_tts)

    turn = asyncio.create_task(
        handler._generate_response_task(start_reply(handler))  # pyright: ignore[reportPrivateUsage]
    )
    await paused.wait()
    # The words before the pause reach the speaker while the tools run, and
    # before the ones already playing run out (TASK-4083).
    await asyncio.wait_for(first.eos.wait(), timeout=1.2)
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


def test_a_finished_sentence_waits_less_for_more_text():
    for text in (" now.", "Ready?", ' done."', "Wait!\n\n"):
        assert segment_idle_s(text) == SENTENCE_IDLE_S
    for text in ("", " the", " first,"):
        assert segment_idle_s(text) == SEGMENT_IDLE_S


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


class OneStream:
    """A speech server template with a single stream, which starts taken."""

    provider_name = "one-stream"

    def __init__(self) -> None:
        self.free = False
        self.tries = 0
        self.opened: list[FakeSession] = []

    def new_session(self, **_: Any) -> Any:
        server = self

        class Opening(FakeSession):
            async def __aenter__(self) -> "Opening":
                server.tries += 1
                if not server.free:
                    raise MissingServiceAtCapacity("tts")
                server.free = False
                server.opened.append(self)
                return self

        return Opening()


async def _call_speech(
    monkeypatch: pytest.MonkeyPatch, server: OneStream
) -> tuple[BawtHubHandler, Any]:
    """The call's own quest for one reply, with nothing consuming its audio."""
    monkeypatch.setattr(stream_line, "SLOT_RETRY_S", 0.01)
    handler = BawtHubHandler()
    handler.tts_voice = None

    async def select_template(_voice: Any) -> OneStream:
        return server

    monkeypatch.setattr(
        handler_mod,
        "get_registry",
        lambda: SimpleNamespace(
            select_template=select_template, realtime_voice_id=lambda voice: voice
        ),
    )

    async def no_playback(*_: Any) -> None:
        return None

    monkeypatch.setattr(handler, "_tts_loop", no_playback)
    await handler.quest_manager.__aenter__()
    reply = start_reply(handler)
    reply.answer_ready.set()
    return handler, await handler.start_up_tts(reply)


@pytest.mark.asyncio
async def test_a_working_bot_takes_no_speech_stream_until_it_has_words(
    monkeypatch: pytest.MonkeyPatch,
):
    server = OneStream()
    server.free = True
    handler, first = await _call_speech(monkeypatch, server)
    await asyncio.wait_for(first.get(), timeout=1)
    server.free = True
    tries = server.tries
    reply = start_reply(handler)
    quest = await handler.start_up_tts(reply)
    assert quest is not None
    await asyncio.sleep(0.05)
    assert server.tries == tries
    reply.answer_ready.set()
    await asyncio.wait_for(quest.get(), timeout=1)
    assert server.tries > tries
    await handler.quest_manager.__aexit__(None, None, None)


@pytest.mark.asyncio
async def test_call_reply_waits_for_a_stream_on_every_segment(
    monkeypatch: pytest.MonkeyPatch,
):
    server = OneStream()
    handler, quest = await _call_speech(monkeypatch, server)
    # Well past the five quick tries a call used to make.
    await asyncio.sleep(0.2)
    assert server.tries > 5 and not server.opened
    server.free = True
    tts = await asyncio.wait_for(quest.get(), timeout=1)

    await tts.send("One.")
    await tts.end_segment()
    later = asyncio.create_task(tts.send(" Two."))
    await asyncio.sleep(0.2)
    assert not later.done()
    server.free = True
    await asyncio.wait_for(later, timeout=1)
    assert [s.sent for s in server.opened] == [["One."], [" Two."]]
    assert handler.output_queue.empty()  # a short wait shows no warning
    await handler.quest_manager.__aexit__(None, None, None)


@pytest.mark.asyncio
async def test_interrupting_ends_the_wait_for_a_stream(
    monkeypatch: pytest.MonkeyPatch,
):
    server = OneStream()
    server.free = True
    handler, quest = await _call_speech(monkeypatch, server)
    tts = await asyncio.wait_for(quest.get(), timeout=1)
    await tts.send("One.")
    await tts.end_segment()
    # The sender itself is not cancelled: the idle flush runs on its own.
    waiting = asyncio.create_task(tts.send(" Two."))
    await asyncio.sleep(0.05)
    await handler.quest_manager.remove("tts")
    await asyncio.wait_for(waiting, timeout=1)
    server.free = True
    tries = server.tries
    await asyncio.sleep(0.05)
    assert server.tries == tries and len(server.opened) == 1
    await handler.quest_manager.__aexit__(None, None, None)


@pytest.mark.asyncio
async def test_long_wait_says_so_once_in_plain_words(
    monkeypatch: pytest.MonkeyPatch,
):
    monkeypatch.setattr(handler_mod, "SPEECH_WAIT_NOTICE_S", 0.02)
    server = OneStream()
    handler, quest = await _call_speech(monkeypatch, server)
    await asyncio.sleep(0.2)
    server.free = True
    await asyncio.wait_for(quest.get(), timeout=1)
    assert handler.output_queue.qsize() == 1
    notice: Any = handler.output_queue.get_nowait()
    assert "waiting its turn" in notice.error.message
    await handler.quest_manager.__aexit__(None, None, None)


@pytest.mark.asyncio
async def test_interrupt_lets_a_half_open_stream_finish_closing():
    """Interrupting closes the speech first, then cancels the sender: the
    stream that was opening is cancelled once, so its close completes."""
    dialing = asyncio.Event()
    closing = asyncio.Event()
    closed = asyncio.Event()

    async def open_next() -> Any:
        dialing.set()
        try:
            await asyncio.Event().wait()
        finally:
            closing.set()
            await asyncio.sleep(0.05)  # the websocket's own close
            closed.set()

    tts = SegmentedTTS(FakeSession(), open_next)  # type: ignore[arg-type]
    await tts.send("One.")
    await tts.end_segment()
    sender = asyncio.create_task(tts.send(" Two."))
    await dialing.wait()
    await tts.__aexit__(None, None, None)
    await closing.wait()
    sender.cancel()
    await asyncio.wait({sender})
    assert closed.is_set()
