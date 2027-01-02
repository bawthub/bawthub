"""What a caller hears and sees, on the real call route (tests/call_harness.py)."""

import asyncio
import gc
from collections.abc import Iterator

import pytest

from bawthub.voice_sessions import voice_sessions
from tests.call_harness import Call, voice_call


@pytest.mark.asyncio
async def test_spoken_words_reach_the_bot_and_its_answer_is_spoken(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    async with voice_call(monkeypatch) as call:
        call.bots.replies.append(["Nine ", "o'clock ", "tonight."])
        call.say("when does it start?")
        done = await call.event("response.audio.done")
        assert call.transcript() == "when does it start?"
        assert call.bots.heard == ["when does it start?"]
        assert call.reply() == "Nine o'clock tonight."
        assert call.reply_seconds() >= 0.3

        await call.listening(done)
        call.say("thanks, that works.")
        await call.event("response.audio.done", done)
        assert call.bots.heard[1:] == ["thanks, that works."]
        assert call.reply(done) == "Okay."


@pytest.fixture
def no_gc() -> Iterator[None]:
    """A connection must close because its turn ended, not when Python tidies up."""
    gc.disable()
    yield
    gc.enable()


@pytest.mark.asyncio
@pytest.mark.usefixtures("no_gc")
async def test_talking_over_the_bot_stops_it_and_sends_the_new_words(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    never = asyncio.Event()

    def slow_talker(call: Call) -> None:
        call.speech.word_s = 2.0

    async with voice_call(monkeypatch, slow_talker) as call:
        first = "The weather this week starts out sunny and then slowly turns grey."
        call.bots.replies.append([first, never, "Then it snows."])
        call.say("what is the weather?")
        await call.event("bawthub.conversation_state", state="speaking_tts")

        call.say("stop, only tomorrow please.")
        cut = await call.event("bawthub.interrupted_by_vad")
        await call.until(lambda: call.bots.open_streams == 0, "first reply cancelled")
        await call.event("response.audio.done", cut)
        assert call.bots.heard[1:] == ["stop, only tomorrow please."]
        assert call.reply(cut) == "Okay."


@pytest.mark.asyncio
async def test_a_refused_message_is_explained_and_the_call_goes_on(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    async with voice_call(monkeypatch) as call:
        call.bots.replies.append(503)
        call.say("are you there?")
        lost = await call.event("bawthub.voice_notice")
        await call.listening(lost)
        assert call.reply() == ""

        call.say("try that again.")
        await call.event("response.audio.done", lost)
        await call.until(lambda: call.reply(lost) == "Okay.", "the second answer")


@pytest.mark.asyncio
async def test_words_after_a_recognizer_restart_are_answered(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr("bawthub.stt_link.STT_LOST_RETRY_SEC", 0.01)
    async with voice_call(monkeypatch) as call:
        await call.recognizer.drop()
        await call.until(lambda: call.recognizer.calls == 2, "reconnected")
        call.say("still with me?")
        await call.event("response.audio.done")
        assert call.bots.heard == ["still with me?"]


@pytest.mark.asyncio
async def test_hanging_up_mid_reply_lets_go_of_everything(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    async with voice_call(monkeypatch) as call:
        call.bots.replies.append(["Let me look that up for you. ", asyncio.Event()])
        call.say("find my keys.")
        await call.until(lambda: call.bots.open_streams == 1, "the reply started")
        assert voice_sessions.status()["active_count"] == 1

        await call.hang_up()
        await call.until(lambda: not call.recognizer.connections, "recognizer closed")
        assert call.recognizer.calls == 1  # hanging up is no reason to redial
        await call.until(lambda: call.bots.open_streams == 0, "reply dropped")
        assert voice_sessions.status()["active_count"] == 0


@pytest.mark.asyncio
async def test_without_a_voice_the_answer_is_shown(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    def mute(call: Call) -> None:
        call.speech.up = False

    async with voice_call(monkeypatch, mute) as call:
        call.bots.replies.append(["Shown, not spoken."])
        call.say("say something nice.")
        await call.event("response.audio.done")
        assert call.bots.heard == ["say something nice."]


@pytest.mark.asyncio
async def test_words_in_review_go_only_when_the_caller_sends_them(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    async with voice_call(monkeypatch, review_seconds=15) as call:
        call.say("buy more milk.")
        held = await call.event("bawthub.pending_submit", text="buy more milk.")
        call.send("bawthub.cancel_pending")
        held = await call.listening(held)

        # A word in the very audio frame of Start over counts as said before it.
        call.rest(0.5)
        call.say("buy more bread.")
        held = await call.event("bawthub.pending_submit", held, text="buy more bread.")
        assert call.bots.heard == []
        call.send("bawthub.force_response")
        await call.event("response.audio.done", held)
        assert call.bots.heard == ["buy more bread."]
