"""TASK-4746: "show me that" on a call is done at once, without the bot."""

import asyncio

import pytest

from tests.call_harness import Call, voice_call

MOCKUP = {"do": "open", "path": "/media/playground?open=pg_1", "label": "The mockup"}


def narrates(call: Call) -> None:
    call.bots.settings = {"narrates_calls": True}


def shows(call: Call) -> None:
    narrates(call)
    call.bots.screen = MOCKUP


@pytest.mark.asyncio
async def test_what_is_asked_for_opens_and_the_bot_never_hears_of_it(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    async with voice_call(monkeypatch, shows) as call:
        call.say("show me the mockup.")
        done = await call.event("response.audio.done")
        [shown] = call.bots.shown
        assert shown["choice"] == MOCKUP and "show me the mockup" in shown["text"]
        assert call.reply() == "It's open." and not call.bots.asked
        # The line on screen is the one saved in the chat.
        words = [e for e in call.events if e["type"] == "response.text.delta"]
        assert {w["line_id"] for w in words} == {f"lv-app-{shown['id']}1"}

        await call.listening(done)
        call.bots.screen = None
        call.bots.usual = ["Yes."]
        call.say("is it any good?")
        await call.event("response.audio.done", done)
        assert "is it any good" in call.bots.heard[0]
        assert "mockup" not in call.bots.heard[0]
    assert not call.bots.saved and not call.bots.cuts


@pytest.mark.asyncio
async def test_the_bot_gets_the_words_when_the_screen_cannot_be_reached(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    async with voice_call(monkeypatch, shows) as call:
        call.bots.refuses_screen = True
        call.bots.usual = ["Here it is."]
        call.say("show me the mockup.")
        await call.event("response.audio.done")
        assert call.reply() == "Here it is." and len(call.bots.asked) == 1


@pytest.mark.asyncio
@pytest.mark.parametrize("speaker", ["bot", "narrator"])
async def test_only_narrator_asks_what_the_words_want(
    monkeypatch: pytest.MonkeyPatch, speaker: str
) -> None:
    async with voice_call(monkeypatch, narrates) as call:
        call.send("session.update", session={"speaker": speaker})
        await call.event("bawthub.speaker", speaker=speaker)
        call.bots.usual = ["Fine."]
        call.say("how are you?")
        await call.event("response.audio.done")
        assert call.bots.decided == (speaker == "narrator")


@pytest.mark.asyncio
async def test_talking_on_before_it_is_settled_opens_nothing(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    async with voice_call(monkeypatch, shows) as call:
        call.bots.decides_after = asyncio.Event()  # never set
        call.say("show me the mockup.")
        await call.until(lambda: call.bots.decided, "it is being settled")
        call.bots.decides_after, call.bots.screen = None, None
        call.bots.usual = ["Both, then."]
        call.say("no wait, tell me about it.")
        await call.event("response.audio.done")
        assert not call.bots.shown
        [heard] = call.bots.heard
        assert "show me the mockup" in heard and "tell me about it" in heard


@pytest.mark.asyncio
async def test_what_has_begun_is_finished_when_the_caller_talks_on(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    async with voice_call(monkeypatch, shows) as call:
        call.bots.shown_after = asyncio.Event()
        call.say("show me the mockup.")
        await call.until(lambda: call.bots.shown, "it is opening")
        call.bots.screen = None
        call.bots.usual = ["Sure."]
        call.say("and what is next?")
        await call.until(lambda: call.bots.heard, "the bot has the next words")
        assert not call.bots.acted
        call.bots.shown_after.set()
        await call.until(lambda: call.bots.acted, "it was finished")
        assert "mockup" not in call.bots.heard[0]


@pytest.mark.asyncio
async def test_a_slow_request_never_replaces_a_later_one(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    async with voice_call(monkeypatch, shows) as call:
        call.bots.shown_after = asyncio.Event()
        call.say("show me the mockup.")
        await call.until(lambda: call.bots.shown, "the first is opening")
        call.say("open the settings.")
        await call.until(lambda: call.bots.decided == 2, "the second is settled")
        await asyncio.sleep(0.2)
        assert len(call.bots.shown) == 1
        call.bots.shown_after.set()
        await call.event("response.audio.done")
        first, second = call.bots.shown
        assert "mockup" in first["text"] and "settings" in second["text"]
        assert call.bots.acted == 2 and not call.bots.asked
