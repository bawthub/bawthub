"""TASK-4751: the bot writes its full reply and says a short version of it."""

import asyncio
import time
from typing import Any

import pytest

from bawthub.voice_sessions import voice_sessions
from tests.call_harness import Call, voice_call


def frame(**fields: Any) -> dict[str, Any]:
    return {"object": "service.narration", **fields}


ON = frame(on=True)
FULL = "I ran all nine of the tests just now and every one of them passed."


def tells(line: str, reply: str = FULL) -> dict[str, Any]:
    return frame(say=line, told=len(reply))


def narrates(call: Call) -> None:
    call.bots.settings = {"narrates_calls": True}


@pytest.fixture(autouse=True)
def cuts_are_allowed(monkeypatch: pytest.MonkeyPatch) -> None:
    """Without a service token no reply is ever shortened, and nothing is proved."""
    monkeypatch.setattr("bawthub.heard_cut.service_headers", lambda: {"X-Test": "1"})


def slowly(call: Call) -> None:
    narrates(call)
    call.speech.word_s = 0.2


@pytest.mark.asyncio
async def test_the_short_version_is_spoken_and_kept_beside_the_reply(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    async with voice_call(monkeypatch, narrates) as call:
        await call.event("bawthub.speaker", speaker="narrator", error="")
        call.bots.replies.append(
            [ON, frame(say="Running them now.", told=0), FULL, tells("All nine pass.")]
        )
        call.say("do the tests pass?")
        done = await call.event("response.audio.done")
        assert call.reply() == "Running them now. All nine pass."
        assert call.bots.asked[0]["own_narrator"] is True

        await call.until(lambda: call.bots.saved, "the line was saved")
        await call.until(lambda: len(call.bots.saved) == 2, "each sentence was saved")
        lines = sorted(call.bots.saved, key=lambda line: line["timestamp"])
        assert [x["content"] for x in lines] == ["Running them now.", "All nine pass."]
        assert all(x["role"] == "assistant" for x in lines)
        assert all(x["id"].startswith("lv-own-") for x in lines)
        words = [e for e in call.events if e["type"] == "response.text.delta"]
        assert {(w["line_id"], w["tells"], w["began"]) for w in words} == {
            (x["id"], x["tells"], x["timestamp"]) for x in lines
        }

        await call.listening(done)
        call.bots.replies.append([ON, "Yes, it is.", tells("Yes.", "Yes, it is.")])
        call.say("is that good?")
        await call.event("response.audio.done", done)
        await call.until(lambda: len(call.bots.saved) == 3, "the next line was saved")
        assert call.bots.saved[2]["id"] not in {x["id"] for x in lines}
    assert len(call.bots.saved) == 3 and not call.bots.cuts


@pytest.mark.asyncio
async def test_a_line_is_in_the_chat_as_soon_as_it_was_heard(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """TASK-4865: with its place in the reply, while the bot is still at work."""
    async with voice_call(monkeypatch, narrates) as call:
        works = asyncio.Event()
        looking = "🔎 Looking at the tests."
        call.bots.replies.append(
            [ON, looking, tells("Looking now.", looking), works, FULL, tells("Done.")]
        )
        call.say("do the tests pass?")
        await call.until(lambda: call.bots.saved, "the first line was saved")
        first = call.bots.saved[0]
        assert (first["content"], first["written"]) == ("Looking now.", 24)
        await asyncio.sleep(0.05)
        works.set()
        await call.event("response.audio.done")
        await call.until(lambda: len(call.bots.saved) == 2, "the next line was saved")
        assert call.bots.saved[1]["content"] == "Done."
        assert call.bots.saved[1]["written"] == 24 + len(FULL)


@pytest.mark.asyncio
@pytest.mark.parametrize("ends", ["talked over", "hung up"])
async def test_cutting_it_short_leaves_the_written_reply_whole(
    monkeypatch: pytest.MonkeyPatch, ends: str
) -> None:
    async with voice_call(monkeypatch, slowly) as call:
        said = "One two three four five six seven eight nine ten eleven twelve."
        call.bots.replies.append([ON, FULL, tells(said), asyncio.Event()])
        call.say("do the tests pass?")
        await call.until(lambda: call.reply(), "it speaks")
        await asyncio.sleep(0.5)  # what was heard goes by the real clock
        if ends == "hung up":
            await call.hang_up()
        else:
            call.say("stop, never mind that.")
            cut = await call.event("bawthub.interrupted_by_vad")
            await call.event("response.audio.done", cut)
        await call.until(lambda: call.bots.saved, "what was heard was saved")
    line = call.bots.saved[0]
    assert said.startswith(line["content"]) and line["content"] != said
    assert [x["id"] for x in call.bots.saved].count(line["id"]) == 1
    assert not call.bots.cuts


def arrives(call: Call, text: str, turn_id: str) -> None:
    """The chat hands the call a reply nobody has heard."""
    asked = call.bots.asked[0]
    assert voice_sessions.speak_in_call(
        asked["user"], asked["bot_id"], text, time.time(), turn_id
    )


@pytest.mark.asyncio
async def test_speaking_in_the_quiet_after_a_line_keeps_its_last_word(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    # TASK-4833: "...how its reply gets fed to the", and the bot still at work.
    async with voice_call(monkeypatch, narrates) as call:
        call.speech.overrun_s = 1.5
        said = "It is looking at how that gets fed to the narrator."
        call.bots.replies.append([ON, FULL, tells(said), asyncio.Event()])
        call.say("do the tests pass?")
        await call.until(lambda: call.reply() == said, "it was said")
        await asyncio.sleep(1.6)  # what was heard goes by the real clock
        call.say("and what else is there?")
        await call.until(lambda: call.bots.saved, "what was heard was saved")
    assert call.bots.saved[0]["content"] == said


@pytest.mark.asyncio
@pytest.mark.parametrize("line", ["It's out.", "", None])
async def test_an_older_reply_is_told_by_narrator_too(
    monkeypatch: pytest.MonkeyPatch,
    caplog: pytest.LogCaptureFixture,
    line: str | None,
) -> None:
    # TASK-4807 says what is still owed while the bot works on the answer.
    monkeypatch.setattr("bawthub.handler.LEAD_IN_WAIT_S", 0.05)
    async with voice_call(monkeypatch, narrates) as call:
        call.bots.retells = line
        works = asyncio.Event()
        call.bots.replies.append([ON, works, FULL, tells("All nine pass.")])
        call.say("do the tests pass?")
        await call.until(lambda: call.bots.asked, "the bot was asked")
        arrives(call, "It shipped.", "older")
        if line != "":
            said = line or "It shipped."
            await call.until(lambda: said in call.reply(), "the older one is said")
        works.set()
        await call.event("response.audio.done")
        first = {"": "", None: "It shipped. "}.get(line, "It's out. ")
        assert call.reply() == f"{first}All nine pass."
        [sent] = call.bots.retold
        assert sent["text"] == "It shipped." and sent["pronoun"] in {
            "she",
            "he",
            "they",
        }
        # Only Narrator's own words are Narrator's lines in the chat.
        kept = ["It's out."] * bool(line) + ["All nine pass."]
        await call.until(lambda: len(call.bots.saved) == len(kept), "it was saved")
        assert sorted(x["content"] for x in call.bots.saved) == sorted(kept)
    failures = [r for r in caplog.records if "Narrator gave no line" in r.message]
    assert len(failures) == (1 if line is None else 0)


@pytest.mark.asyncio
@pytest.mark.parametrize("line", ["He finished: it all works.", ""])
async def test_an_answer_that_waited_for_the_turn_to_end_is_narrators(
    monkeypatch: pytest.MonkeyPatch, line: str
) -> None:
    """They speak as the bot's turn ends: its answer reaches the call on its own."""
    async with voice_call(monkeypatch, narrates) as call:
        call.bots.retells = line
        call.bots.replies.append([ON, FULL, tells("All nine pass.")])
        call.say("do the tests pass?")
        done = await call.event("response.audio.done")
        await call.listening(done)
        before = call.reply()
        arrives(call, FULL, "ended")
        if line:
            await call.event("response.audio.done", done)
            await call.until(lambda: len(call.bots.saved) == 2, "the line was saved")
            assert call.bots.saved[1]["content"] == line
            assert "tells" not in call.bots.saved[1]
        else:  # told already
            await call.until(lambda: call.bots.retold, "Narrator was asked")
            await asyncio.sleep(0.1)
            assert call.reply() == before and len(call.bots.saved) == 1
        assert FULL not in "".join(
            e["delta"] for e in call.events if e["type"] == "response.text.delta"
        )


@pytest.mark.asyncio
async def test_the_whole_reply_is_read_when_there_is_no_short_version(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    async with voice_call(monkeypatch, narrates) as call:
        call.bots.replies.append([FULL])
        call.say("do the tests pass?")
        done = await call.event("response.audio.done")
        assert call.reply() == FULL
        [_, now] = [e for e in call.events if e["type"] == "bawthub.speaker"]
        assert now["speaker"] == "bot" and now["error"]

        await call.listening(done)  # and it isn't asked for again
        call.say("thanks a lot.")
        await call.event("response.audio.done", done)
        assert "own_narrator" not in call.bots.asked[1]
    assert not call.bots.saved


@pytest.mark.asyncio
async def test_the_caller_changes_between_short_and_whole_replies(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    async with voice_call(monkeypatch) as call:
        call.bots.usual = [FULL]
        call.say("do the tests pass?")
        done = await call.event("response.audio.done")
        assert "own_narrator" not in call.bots.asked[0]
        await call.listening(done)

        call.send("session.update", session={"speaker": "narrator"})
        told = await call.event("bawthub.speaker", speaker="narrator", error="")
        call.bots.usual = [ON, FULL, tells("All nine pass.")]
        call.say("say that again.")
        done = await call.event("response.audio.done", told)
        assert call.reply(told) == "All nine pass."
        await call.listening(done)

        call.send("session.update", session={"speaker": "bot"})
        told = await call.event("bawthub.speaker", done, speaker="bot", error="")
        call.bots.usual = [FULL]
        call.say("and once more.")
        await call.event("response.audio.done", told)
        assert call.reply(told) == FULL
    assert len(call.bots.saved) == 1
