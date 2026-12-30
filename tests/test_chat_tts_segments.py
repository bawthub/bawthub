"""TASK-3339: a turn whose text pauses (an agent's bubbles) is spoken in full.

Moshi speaks a word only once it has seen the next words or EOS, so a bubble
followed by minutes of tool calls played about one word. After a pause the
turn ends its Moshi session so the bubble plays out, and later text opens a
new session on the same turn.
"""

import asyncio
import json
from collections.abc import AsyncIterator, Callable
from typing import Protocol, cast
from unittest.mock import AsyncMock

import pytest

from bawthub.tts import chat_turn, held_turns, segmented
from bawthub.tts.base_provider import TTSAudioChunk, TTSWordTiming
from bawthub.tts.opus_output import OpusOutput


class Turn(Protocol):
    async def start(self) -> None: ...

    async def feed(self, text: str) -> None: ...

    async def finish(self, fallback_text: str | None = None) -> None: ...

    async def cancel(self) -> None: ...


turn_synth = cast(Callable[..., Turn], chat_turn.TurnSynth)


class Session:
    """Like Moshi: nothing is spoken until EOS, then the text's audio."""

    def __init__(self) -> None:
        self.sent: list[str] = []
        self.eos = asyncio.Event()
        self.exited = False

    async def __aenter__(self) -> "Session":
        return self

    async def __aexit__(self, *_args: object) -> None:
        self.exited = True

    async def send(self, text: str) -> None:
        assert not self.eos.is_set(), "text sent after EOS"
        self.sent.append(text)

    def follow(self, previous: object) -> None:
        pass

    async def send_eos(self) -> None:
        self.eos.set()

    def __aiter__(self) -> AsyncIterator[TTSAudioChunk | TTSWordTiming]:
        return self.stream()

    async def stream(self) -> AsyncIterator[TTSAudioChunk | TTSWordTiming]:
        await self.eos.wait()
        yield TTSWordTiming(text="".join(self.sent).split()[0], start_s=0.1, stop_s=0.4)
        yield TTSAudioChunk(pcm=[0.1] * 24000, sample_rate=24000)


class Template:
    def __init__(self) -> None:
        self.sessions: list[Session] = []

    def new_session(self, **_kwargs: object) -> Session:
        session = Session()
        self.sessions.append(session)
        return session


def make_turn(template: Template, drained: asyncio.Event) -> tuple[Turn, AsyncMock]:
    socket = AsyncMock()
    turn = turn_synth(
        websocket=socket,
        send_lock=asyncio.Lock(),
        turn_id="t1",
        template=template,
        engine_voice="melina",
        opus_writer=OpusOutput(),
        seq_box=[0],
        on_done=lambda _turn: drained.set(),
    )
    return turn, socket


@pytest.fixture(autouse=True)
def short_pause(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(segmented, "SEGMENT_IDLE_S", 0.05)
    monkeypatch.setattr(segmented, "SENTENCE_IDLE_S", 0.05)
    monkeypatch.setattr(chat_turn, "OPENING_HOLD_CHARS", 0)


@pytest.mark.asyncio
async def test_a_bubble_followed_by_a_pause_plays_out_before_the_next() -> None:
    template = Template()
    drained = asyncio.Event()
    turn, socket = make_turn(template, drained)
    await turn.start()

    await turn.feed("Checking the face tint now.")
    await asyncio.sleep(0.2)  # the agent runs its tools
    first = template.sessions[0]
    assert first.eos.is_set(), "the bubble waited on text that wasn't coming"
    audio_before = [json.loads(c.args[0]) for c in socket.send_text.call_args_list]
    assert any(e["type"] == "audio" for e in audio_before)

    await turn.feed("Found it, the tint was dropped.")
    await turn.finish()
    await asyncio.wait_for(drained.wait(), 2)

    assert [s.sent for s in template.sessions] == [
        ["Checking the face tint now."],
        ["Found it, the tint was dropped."],
    ]
    assert all(s.exited for s in template.sessions)
    events = [json.loads(c.args[0]) for c in socket.send_text.call_args_list]
    assert [e["type"] for e in events].count("done") == 1
    assert events[-1]["type"] == "done"
    # Word times run on the turn's clock across sessions.
    words = [(e["text"], e["at"]) for e in events if e["type"] == "word"]
    assert words[0] == ("Checking", 0.1)
    assert words[1][0] == "Found" and words[1][1] >= 1.1
    times = [e["t"] for e in events if e["type"] == "audio"]
    assert times == sorted(times)


@pytest.mark.asyncio
async def test_steady_text_stays_one_session() -> None:
    template = Template()
    drained = asyncio.Event()
    turn, _socket = make_turn(template, drained)
    await turn.start()
    for word in ("One ", "two ", "three."):
        await turn.feed(word)
        await asyncio.sleep(0.01)
    await turn.finish()
    await asyncio.wait_for(drained.wait(), 2)
    assert [s.sent for s in template.sessions] == [["One ", "two ", "three."]]


@pytest.mark.asyncio
async def test_turn_ending_after_a_pause_opens_nothing_new() -> None:
    template = Template()
    drained = asyncio.Event()
    turn, socket = make_turn(template, drained)
    await turn.start()
    await turn.feed("All done.")
    await asyncio.sleep(0.2)
    await turn.finish()
    await asyncio.wait_for(drained.wait(), 2)
    assert len(template.sessions) == 1
    events = [json.loads(c.args[0]) for c in socket.send_text.call_args_list]
    assert [e["type"] for e in events].count("done") == 1


@pytest.mark.asyncio
async def test_cancel_between_bubbles_closes_every_session() -> None:
    template = Template()
    drained = asyncio.Event()
    turn, _socket = make_turn(template, drained)
    await turn.start()
    await turn.feed("First bubble.")
    await asyncio.sleep(0.2)
    await turn.feed("Second bubble.")
    await turn.cancel()
    assert drained.is_set()
    assert len(template.sessions) == 2
    assert all(s.exited for s in template.sessions)


@pytest.mark.asyncio
async def test_stop_while_next_segment_waits_for_ready_closes_it() -> None:
    """Review: a stop during admission must not leak the late session."""
    gate = asyncio.Event()

    class SlowSession(Session):
        async def __aenter__(self) -> "SlowSession":
            await gate.wait()
            return self

    class SlowTemplate(Template):
        def new_session(self, **_kwargs: object) -> Session:
            session = SlowSession() if self.sessions else Session()
            self.sessions.append(session)
            return session

    template = SlowTemplate()
    drained = asyncio.Event()
    turn, _socket = make_turn(template, drained)
    gate.set()
    await turn.start()
    await turn.feed("First bubble.")
    await asyncio.sleep(0.2)  # idle EOS ends the first segment
    gate.clear()
    feeding = asyncio.create_task(turn.feed("Second bubble."))
    await asyncio.sleep(0.01)  # the second session waits for Ready
    await turn.cancel()
    gate.set()
    await feeding
    await turn.finish("First bubble. Second bubble. Late.")
    assert len(template.sessions) == 2
    late = template.sessions[1]
    assert late.sent == [], "text sent after the stop"
    assert late.exited, "the late session was left open"


@pytest.mark.asyncio
async def test_idle_eos_failure_still_finishes_cleanup() -> None:
    """Review: an idle EOS failure must not cancel its own cleanup."""

    class FailingEos(Session):
        async def send_eos(self) -> None:
            raise RuntimeError("socket gone")

        async def __aexit__(self, *_args: object) -> None:
            await asyncio.sleep(0.01)
            self.exited = True

    class FailingTemplate(Template):
        def new_session(self, **_kwargs: object) -> Session:
            session = FailingEos()
            self.sessions.append(session)
            return session

    template = FailingTemplate()
    drained = asyncio.Event()
    turn, socket = make_turn(template, drained)
    await turn.start()
    await turn.feed("A bubble.")
    await asyncio.wait_for(drained.wait(), 2)
    await asyncio.sleep(0.05)
    assert all(s.exited for s in template.sessions)
    events = [json.loads(c.args[0]) for c in socket.send_text.call_args_list]
    assert any(e["type"] == "error" for e in events)


@pytest.mark.asyncio
async def test_a_short_opening_before_a_pause_is_spoken(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(chat_turn, "OPENING_HOLD_CHARS", 40)
    template = Template()
    drained = asyncio.Event()
    turn, _socket = make_turn(template, drained)
    await turn.start()
    assert template.sessions == []

    await turn.feed("On it.")
    assert template.sessions == [], "still held back"
    await asyncio.sleep(0.2)  # the bot starts its tools
    assert template.sessions[0].sent == ["On it."]
    assert template.sessions[0].eos.is_set()

    await turn.finish()
    await asyncio.wait_for(drained.wait(), 2)


def _events(socket: AsyncMock) -> list[str]:
    """Frame types in order, runs of audio as one."""
    types = [json.loads(c.args[0])["type"] for c in socket.send_text.call_args_list]
    kept = [t for t in types if t != "word"]
    return [t for i, t in enumerate(kept) if i == 0 or kept[i - 1] != t]


@pytest.mark.asyncio
async def test_the_page_is_told_where_a_bubble_ends_not_where_it_pauses() -> None:
    """TASK-4681: a pause splits the speech, only a tool ends the bubble."""
    template = Template()
    drained = asyncio.Event()
    turn, socket = make_turn(template, drained)
    synth = cast(chat_turn.TurnSynth, turn)
    await turn.start()
    await turn.feed("One sentence.")
    await asyncio.sleep(0.2)
    await turn.feed("Another, same bubble.")
    await synth.end_bubble()
    await synth.end_bubble()  # the bot's next tool, nothing written between
    await turn.feed("The next bubble.")
    await turn.finish()
    await asyncio.wait_for(drained.wait(), 2)
    assert len(template.sessions) == 3
    assert _events(socket) == ["audio", "bubble_end", "audio", "done"]


@pytest.mark.asyncio
async def test_a_bubble_that_already_played_out_still_gets_its_end() -> None:
    template = Template()
    drained = asyncio.Event()
    turn, socket = make_turn(template, drained)
    await turn.start()
    await turn.feed("On it.")
    await asyncio.sleep(0.2)
    await cast(chat_turn.TurnSynth, turn).end_bubble()
    await asyncio.sleep(0.05)
    assert _events(socket) == ["audio", "bubble_end"]
    await turn.cancel()


@pytest.mark.parametrize(
    ("event", "ends"),
    [
        ({"_type": "tool_event", "event": "tool_start"}, True),
        ({"_type": "tool_event", "event": "tool_end"}, False),
        (
            {"_type": "tool_event", "event": "tool_start", "parent_tool_use_id": "t"},
            False,
        ),
        ({"_type": "tts_delta", "delta": "Hi"}, False),
    ],
)
def test_only_the_bots_own_tool_ends_its_bubble(event: dict, ends: bool) -> None:
    assert held_turns.ends_bubble(event) is ends
