"""Barge-in regression: interrupt_bot runs on the real handler after FastRTC removal."""

import time
from typing import Any

import numpy as np
import pytest

from bawthub import openai_realtime_api_events as ora
from bawthub.handler import BawtHubHandler
from bawthub.heard_cut import HeardTracker
from bawthub.reply import Reply
from bawthub.tts.call_turns import take_release
from bawthub.voice_sessions import voice_sessions


@pytest.mark.asyncio
async def test_interrupt_bot_clears_output_and_releases_turn(
    monkeypatch: pytest.MonkeyPatch,
):
    handler = BawtHubHandler()
    monkeypatch.setattr(handler.chatbot, "conversation_state", lambda: "bot_speaking")
    handler.chatbot.chat_history = [
        {"role": "user", "content": "hi"},
        {"role": "assistant", "content": "hello there"},
    ]
    stale = np.ones(4, dtype=np.float32)
    await handler.output_queue.put((24000, stale))
    handler.reply.over = False

    await handler.interrupt_bot()

    items = []
    while not handler.output_queue.empty():
        items.append(handler.output_queue.get_nowait())
    assert not any(isinstance(item, tuple) and item[1] is stale for item in items)
    assert isinstance(items[-1], ora.BawtHubInterruptedByVAD)
    assert handler.turn_in_flight is False


NOW = 100.0


def _replying(monkeypatch: pytest.MonkeyPatch, **reply: Any) -> BawtHubHandler:
    """A call with an agent's reply in flight."""
    handler = BawtHubHandler()
    handler.agent_bot, handler.tts_mode, handler.user_id = True, True, "talker"
    monkeypatch.setattr(handler.chatbot, "conversation_state", lambda: "bot_speaking")
    handler.chatbot.chat_history = [
        {"role": "user", "content": "hi"},
        {"role": "assistant", "content": ""},
    ]
    monkeypatch.setattr(handler, "playback_clock", lambda: NOW)
    monkeypatch.setattr(handler, "_free_to_speak", lambda: False)
    take_release("asked")
    handler.reply = Reply(handler.output_queue, chat_ref=("asked", 5.0), **reply)
    return handler


def _heard(words: str, said_s: float, audio_s: float) -> HeardTracker:
    heard = HeardTracker("", None, None)
    heard.raw = words
    for word in words.split():
        heard.add_word(word)
    heard.add_timing(words, said_s)
    heard.add_audio(audio_s)
    return heard


@pytest.mark.asyncio
async def test_answer_talked_over_before_a_word_is_given_back(
    monkeypatch: pytest.MonkeyPatch,
):
    # TASK-4091: speaking while an agent works doesn't cancel its answer.
    handler = _replying(monkeypatch)
    offered: list[int] = []
    stop = voice_sessions.on_call_end("talker", lambda: offered.append(1))
    await handler.interrupt_bot()
    stop()
    assert take_release("asked") == (5.0, None)
    assert offered == [1]


@pytest.mark.asyncio
@pytest.mark.parametrize("chat_bot", [False, True])
async def test_audio_queued_but_not_heard_counts_as_unheard(
    monkeypatch: pytest.MonkeyPatch, chat_bot: bool
):
    handler = _replying(
        monkeypatch,
        audio_start=NOW - 0.1,
        audio_end=NOW + 1.9,
        heard=_heard("Hello", 0.5, 2.0),
    )
    handler.agent_bot = not chat_bot
    await handler.interrupt_bot()
    # A chat bot's answer gives way to the caller's next words, as always.
    assert (take_release("asked") is None) is chat_bot


@pytest.mark.asyncio
async def test_a_reply_cut_off_mid_speech_stays_cut(monkeypatch: pytest.MonkeyPatch):
    handler = _replying(
        monkeypatch,
        audio_start=NOW - 1.0,
        audio_end=NOW + 1.0,
        heard=_heard("Hello", 0.5, 2.0),
    )
    await handler.interrupt_bot()
    assert take_release("asked") is None


@pytest.mark.asyncio
async def test_talking_in_the_quiet_while_an_agent_works_keeps_the_rest(
    monkeypatch: pytest.MonkeyPatch,
):
    handler = _replying(
        monkeypatch,
        audio_start=NOW - 12,
        audio_end=NOW - 10,
        heard=_heard("Checking", 0.5, 2.0),
    )
    await handler.interrupt_bot()
    release = take_release("asked")
    assert release is not None and release.heard_until is not None
    assert time.time() - release.heard_until == pytest.approx(10.5, abs=1)


@pytest.mark.asyncio
@pytest.mark.parametrize("over", [False, True])
async def test_hanging_up_in_the_quiet_while_a_bot_works_leaves_the_rest_to_chat(
    monkeypatch: pytest.MonkeyPatch, over: bool
):
    # TASK-4091: its first line was heard; the text after its tools was lost.
    handler = _replying(
        monkeypatch,
        audio_start=NOW - 9,
        audio_end=NOW - 7,
        heard=_heard("Checking", 0.5, 2.0),
        over=over,
    )
    await handler.cleanup()
    release = take_release("asked")
    if over:
        assert release is None
    else:
        assert release is not None and release.heard_until is not None
        assert time.time() - release.heard_until == pytest.approx(7.5, abs=1)


@pytest.mark.asyncio
async def test_a_waiting_reply_talked_over_before_a_word_waits_again(
    monkeypatch: pytest.MonkeyPatch,
):
    handler = _replying(monkeypatch, scripted="News.")
    await handler.interrupt_bot()
    assert list(handler._delivered) == [("News.", 5.0, "asked")]  # pyright: ignore[reportPrivateUsage]
    await handler.cleanup()


@pytest.mark.asyncio
@pytest.mark.parametrize("some_heard", [False, True])
async def test_a_reply_cut_off_mid_speech_puts_older_ones_behind(
    monkeypatch: pytest.MonkeyPatch, some_heard: bool
):
    # TASK-4100: hearing part of a newer reply is enough to leave older ones
    # as text. One talked over before a word is not.
    playing: dict[str, Any] = {
        "audio_start": NOW - 1.0,
        "audio_end": NOW + 1.0,
        "heard": _heard("Hello", 0.5, 2.0),
    }
    handler = _replying(monkeypatch, **(playing if some_heard else {}))
    await handler.interrupt_bot()
    handler.speak_delivered("Older.", 4.0, "older")
    handler.speak_delivered("The rest of it.", 5.0, "same")
    spoken = []
    while chosen := await handler._next_delivered():  # pyright: ignore[reportPrivateUsage]
        spoken.append(chosen[0])
    assert spoken == (
        ["The rest of it."] if some_heard else ["Older.", "The rest of it."]
    )
    await handler.cleanup()


@pytest.mark.asyncio
@pytest.mark.parametrize("scripted", [None, "News."])
async def test_stop_talking_drops_the_reply(
    monkeypatch: pytest.MonkeyPatch, scripted: str | None
):
    handler = _replying(monkeypatch, scripted=scripted)
    await handler.stop_talking()
    assert take_release("asked") is None
    assert not handler._delivered  # pyright: ignore[reportPrivateUsage]
