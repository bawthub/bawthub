"""TASK-4544: what the caller says while the recognizer is silent isn't lost."""

import asyncio
from collections.abc import AsyncIterator
from typing import Any, cast
from unittest.mock import AsyncMock

import numpy as np
import pytest
import websockets

from bawthub import stt_final_pass, stt_link, utterance_review
from bawthub.constants import FRAME_TIME_SEC, SAMPLE_RATE, SAMPLES_PER_FRAME
from bawthub.exceptions import (
    MissingServiceAtCapacity,
    MissingServiceTimeout,
    MissingServiceUnavailable,
)
from bawthub.handler import BawtHubHandler
from bawthub.stream_types import audio_to_float32
from bawthub.stt.speech_to_text import STTWordMessage
from bawthub.stt_link import REPLAY_LEAD_SEC, REPLAY_MAX_SEC
from tests.call_harness import FRAMES_PER_WORD, voice_call

HEARD = "find the site that"
MISSED = " ".join(f"word{i}" for i in range(24)) + " please."  # 10 s


@pytest.mark.asyncio
@pytest.mark.parametrize("silent_pause", [1.0, 0.0])
async def test_words_said_while_the_recognizer_is_silent_reach_the_same_turn(
    monkeypatch: pytest.MonkeyPatch, silent_pause: float
) -> None:
    async with voice_call(monkeypatch) as call:
        call.recognizer.silent_pause = silent_pause
        call.say(HEARD)
        await call.until(lambda: call.transcript() == HEARD, "the first words")
        call.recognizer.go_silent()
        call.say(MISSED)
        await call.event("response.audio.done")
        assert call.bots.heard == [f"{HEARD} {MISSED}"]
        assert call.recognizer.calls == 2


@pytest.mark.asyncio
@pytest.mark.parametrize("silent_pause", [1.0, 0.0])
async def test_the_words_on_screen_go_on_soon_after_the_recognizer_goes_silent(
    monkeypatch: pytest.MonkeyPatch, silent_pause: float
) -> None:
    """TASK-4758: they stood still for six seconds while the caller talked."""
    async with voice_call(monkeypatch) as call:
        call.recognizer.silent_pause = silent_pause
        call.say(HEARD)
        await call.until(lambda: call.transcript() == HEARD, "the first words")
        call.recognizer.go_silent()
        call.say(MISSED)
        frames = len(MISSED.split()) * FRAMES_PER_WORD
        await call.until(lambda: call.recognizer.calls == 2, "a fresh recognizer")
        said = (frames - call.unsaid_frames()) * FRAME_TIME_SEC
        assert said < 3.0
        await call.event("response.audio.done")
        assert call.bots.heard == [f"{HEARD} {MISSED}"]
        assert call.recognizer.calls == 2


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("score", "confirmed", "swaps"),
    [(0.6, True, 1), (0.1, True, 0), (0.1, False, 1), (None, False, 1)],
    ids=["the caller", "another voice", "maybe another mic", "no voice stored"],
)
@pytest.mark.parametrize("heard", ["find the", ""], ids=["mid-turn", "just cut in"])
async def test_while_they_talk_only_the_callers_voice_gets_a_fresh_recognizer(
    monkeypatch: pytest.MonkeyPatch,
    score: float | None,
    confirmed: bool,
    swaps: int,
    heard: str,
) -> None:
    """A voice that cuts a reply off leaves a turn with no words in it yet."""
    handler = BawtHubHandler()
    async with handler.quest_manager:
        await connect(monkeypatch, handler, *(Recognizer() for _ in range(5)))
        del handler.stt_link.watch_deafness  # the real one, which counts the sound
        handler.chatbot.chat_history = [{"role": "user", "content": heard}]
        handler.voice_filter.confirmed = confirmed
        judge = AsyncMock(return_value=score)
        monkeypatch.setattr(handler.voice_filter, "score_over_playback", judge)
        for number in range(60):  # 4.8 s, under what watch_deafness waits for
            await talk(handler, number, 1)
            await asyncio.sleep(0)
            if handler.stt_link.reconnect_task is not None:
                await asyncio.wait({handler.stt_link.reconnect_task})
        assert connections() == swaps + 1
        assert judge.await_count <= 4  # once a second
        await handler.cleanup()


@pytest.mark.asyncio
async def test_a_short_silent_stretch_reaches_the_same_turn_after_the_caller_stops(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    async with voice_call(monkeypatch) as call:
        call.say(HEARD)
        await call.until(lambda: call.transcript() == HEARD, "the first words")
        call.recognizer.go_silent()
        call.say("has the creature on it.")  # 2 s
        await call.event("response.audio.done")
        assert call.bots.heard == [f"{HEARD} has the creature on it."]
        assert call.recognizer.calls == 2


FIRST = "please find the site that has the creature on it."  # 4 s


@pytest.mark.asyncio
@pytest.mark.parametrize("before", ["", "hello there bot."], ids=["first", "later"])
@pytest.mark.parametrize("said", ["did it fail?", FIRST], ids=["short", "long"])
async def test_a_whole_sentence_nobody_heard_is_recovered_without_a_turn(
    monkeypatch: pytest.MonkeyPatch, before: str, said: str
) -> None:
    """The level gate knows the caller only when they were heard before."""
    async with voice_call(monkeypatch) as call:
        place = 0
        if before:
            call.say(before)
            place = await call.event("response.audio.done")
            await call.listening(place)
        await call.until(lambda: call.recognizer.connections, "the recognizer")
        call.rest(3)
        await asyncio.sleep(0.2)
        call.recognizer.go_silent()
        call.say(said)
        await call.event("response.audio.done", place)
        assert call.bots.heard[-1] == said
        assert call.recognizer.calls == 2


@pytest.mark.asyncio
@pytest.mark.parametrize("said", ["did it fail?", FIRST], ids=["short", "long"])
@pytest.mark.parametrize("spoken", ["", "One sec. "], ids=["silent", "said a line"])
async def test_a_question_nobody_heard_reaches_a_bot_still_working(
    monkeypatch: pytest.MonkeyPatch, said: str, spoken: str
) -> None:
    """TASK-4875: it was lost, as only a call waiting for the caller looked."""
    async with voice_call(monkeypatch) as call:
        working = asyncio.Event()
        call.bots.replies.append([spoken, working, "Done."] if spoken else [working])
        call.say("run the check.")
        await call.until(lambda: call.bots.heard, "the first message")
        if spoken:
            await call.event("response.audio.delta")
            # Until it has been heard, as playback here is slower than the mic.
            await asyncio.sleep(call.reply_seconds() + 1)
        call.rest(6)
        await call.until(lambda: not call.unsaid_frames(), "a long quiet")
        call.recognizer.go_silent()
        call.say(said)
        await call.until(lambda: len(call.bots.heard) == 2, "the question")
        assert call.bots.heard[1] == said
        assert call.recognizer.calls == 2


def reread_as(monkeypatch: pytest.MonkeyPatch, text: str) -> None:
    """The re-read hears ``text``, spread over whatever audio it is given."""

    async def transcribe(audio: np.ndarray, *_: Any, **__: Any) -> list[dict[str, Any]]:
        words = text.split()
        each = len(audio) / SAMPLE_RATE / len(words)
        return [
            {"text": w, "start": i * each, "end": (i + 0.9) * each}
            for i, w in enumerate(words)
        ]

    monkeypatch.setattr(stt_final_pass, "configured", lambda: True)
    monkeypatch.setattr(stt_final_pass, "transcribe", transcribe)


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("case", "junk", "again"),
    [
        ("a slot is free", "BO", True),
        ("no slot is free", "BO", True),
        ("no long quiet", "BO", False),
        ("partly heard", "please find", False),
        ("no connection to be had", "BO", False),
    ],
)
async def test_junk_heard_after_a_long_quiet_is_replaced_by_what_was_said(
    monkeypatch: pytest.MonkeyPatch, case: str, junk: str, again: bool
) -> None:
    if case == "no long quiet":  # call time outruns the clock here
        monkeypatch.setattr(utterance_review, "LONG_QUIET_SEC", 1e6)
    # A fresh connection here is this check's doing, not the mid-turn one's.
    monkeypatch.setattr(stt_link.SttLink, "watch_stall", lambda *_: None)
    async with voice_call(monkeypatch) as call:
        call.recognizer.slots = 1 if case == "no slot is free" else 2
        call.recognizer.junk = junk
        call.say("hello there bot.")
        place = await call.event("response.audio.done")
        await call.listening(place)
        call.rest(35)
        await asyncio.sleep(35 / FRAME_TIME_SEC * 0.0025)
        reread_as(monkeypatch, "please find it")
        if case == "no connection to be had":
            refused = AsyncMock(side_effect=ConnectionRefusedError)
            monkeypatch.setattr(stt_link, "connect_stt", refused)
        call.recognizer.go_silent()
        call.say("please find it")  # too short for the wordless check
        await call.event("response.audio.done", place)
        assert len(call.bots.heard) == 2
        if again:
            assert call.bots.heard[1] == "please find it"
        assert call.recognizer.calls == (2 if again else 1)


@pytest.mark.parametrize(
    ("live", "said", "junk"),
    [
        ("BO", "Seven yellow tulips are growing beside the garden gate.", True),
        ("I' was yeah I'm", "How often should I water the rosemary indoors?", True),
        ("what' the what'", "What's a good way to keep basil alive?", True),
        ("Which is bigger, Lake Geary?", "Which is bigger, Lake Erie?", False),
        ("The sharp smell of", "The sharp smell of pine in the morning.", False),
        ("Witches bigger", "Which is bigger", False),
        ("Yes.", "Yes, please.", False),
        ("Hm", "Thank you.", False),
    ],
)
def test_only_words_unlike_the_speech_are_junk(
    live: str, said: str, junk: bool
) -> None:
    words = [
        {"text": w, "start": i, "end": i + 0.5} for i, w in enumerate(said.split())
    ]
    assert stt_final_pass.misheard(words, live) is junk


async def unheard_sound(
    handler: BawtHubHandler, judge: AsyncMock, times: int = 1
) -> None:
    """2.4 s of sound and a pause, with no word; ``judge`` scores its voice."""
    handler.voice_filter.score_over_playback = judge
    for _ in range(times):
        await talk(handler, 0, 30)
        for _ in range(12):
            quiet = np.zeros((1, SAMPLES_PER_FRAME), dtype=np.int16)
            await handler.receive((SAMPLE_RATE, quiet))
        await reconnected(handler)


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("score", "confirmed", "dials"),
    [(0.6, True, 3), (0.1, True, 0), (0.1, False, 1), (None, False, 1)],
    ids=["the caller", "another voice", "maybe another mic", "no voice stored"],
)
async def test_only_the_callers_unheard_voice_gets_a_fresh_recognizer(
    monkeypatch: pytest.MonkeyPatch,
    score: float | None,
    confirmed: bool,
    dials: int,
) -> None:
    handler = BawtHubHandler()
    async with handler.quest_manager:
        await connect(monkeypatch, handler, *(Recognizer() for _ in range(5)))
        handler.voice_filter.confirmed = confirmed
        await unheard_sound(handler, AsyncMock(return_value=score), times=3)
        assert connections() == dials + 1
        await handler.cleanup()


@pytest.mark.asyncio
@pytest.mark.parametrize("heard", ["", "find the"], ids=["woken by name", "mid-turn"])
async def test_sound_the_recognizer_has_not_got_to_yet_is_not_a_stall(
    monkeypatch: pytest.MonkeyPatch, heard: str
) -> None:
    """TASK-4990: a speaker woken by name sends its saved sound all at once."""
    handler, stt = BawtHubHandler(), Recognizer()
    async with handler.quest_manager:
        await connect(monkeypatch, handler, stt, Recognizer())
        del handler.stt_link.watch_deafness  # the real one, which counts the sound
        if heard:
            handler.chatbot.chat_history = [{"role": "user", "content": heard}]
        for number in range(40):  # 3.2 s
            stt.behind_sec = number * FRAME_TIME_SEC
            await talk(handler, number, 1)
        assert handler.stt_link.reconnect_task is None
        stt.behind_sec = 0.5  # it has read all that, and gave no word
        await talk(handler, 40, 1)
        await reconnected(handler)
        assert connections() == 2
        await handler.cleanup()


@pytest.mark.asyncio
async def test_a_long_word_in_the_middle_of_a_turn_is_not_a_stall(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """TASK-4990: the longest one measured gave nothing for 1.84 s."""
    handler, stt = BawtHubHandler(), Recognizer()
    async with handler.quest_manager:
        await connect(monkeypatch, handler, stt, Recognizer())
        del handler.stt_link.watch_deafness  # the real one, which counts the sound
        handler.chatbot.chat_history = [{"role": "user", "content": "find the"}]
        for number in range(3):
            await talk(handler, number * 23, 23)  # 1.84 s
            stt.received_words += 1
        assert handler.stt_link.reconnect_task is None
        assert connections() == 1
        await handler.cleanup()


@pytest.mark.asyncio
async def test_one_noise_does_not_use_up_the_only_fresh_recognizer(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """TASK-4544: the connection it got can go deaf too, before they speak."""
    handler = BawtHubHandler()
    async with handler.quest_manager:
        await connect(monkeypatch, handler, *(Recognizer() for _ in range(5)))
        judge = AsyncMock(return_value=None)
        await unheard_sound(handler, judge, times=2)
        assert connections() == 2
        monkeypatch.setattr("bawthub.stt_link.UNHEARD_RETRY_SEC", 1.0)  # it is over
        await unheard_sound(handler, judge)
        assert connections() == 3
        await handler.cleanup()


@pytest.mark.asyncio
@pytest.mark.parametrize("before", ["", HEARD], ids=["no turn yet", "mid-turn"])
async def test_a_recognizer_with_one_slot_still_recovers(
    monkeypatch: pytest.MonkeyPatch, before: str
) -> None:
    """The silent connection holds the only slot the new one could take."""
    async with voice_call(monkeypatch) as call:
        call.recognizer.slots = 1
        await call.until(lambda: call.recognizer.connections, "the recognizer")
        if before:
            call.say(before)
            await call.until(lambda: call.transcript() == before, "the first words")
        else:
            call.rest(3)
            await asyncio.sleep(0.2)
        call.recognizer.go_silent()
        call.say(FIRST)
        await call.event("response.audio.done")
        assert " ".join(call.bots.heard[-1].split()) == f"{before} {FIRST}".strip()
        assert call.recognizer.refused
        assert call.recognizer.calls == 2


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("slot_wait_sec", "warnings"), [(60.0, 0), (0.0, 1)], ids=["at once", "later"]
)
async def test_a_full_recognizer_is_dialled_until_it_has_room(
    monkeypatch: pytest.MonkeyPatch, slot_wait_sec: float, warnings: int
) -> None:
    """The caller is only told when the slot doesn't come free at once."""
    monkeypatch.setattr("bawthub.stt_link.STT_SLOT_WAIT_SEC", slot_wait_sec)
    monkeypatch.setattr("bawthub.stt_link.STT_SLOT_RETRY_SEC", 0.01)
    monkeypatch.setattr("bawthub.stt_link.STT_LOST_RETRY_SEC", 0.01)
    handler, old, fresh = BawtHubHandler(), Recognizer(), Recognizer()
    async with handler.quest_manager:
        await connect(monkeypatch, handler, old)
        full = MissingServiceAtCapacity("stt")
        dials(full, full, full, fresh)
        await talk(handler, 0, 20)
        tell = AsyncMock()
        monkeypatch.setattr(handler.output_queue, "put", tell)
        await reconnect(handler)
        assert tell.await_count == warnings
        assert old.sent.is_set()  # closed, so its slot is free
        assert numbers(fresh) == list(range(20))
        assert cast(Any, handler.stt_link.stt) is fresh
        await handler.cleanup()


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "failure", [MissingServiceTimeout("stt"), MissingServiceUnavailable("stt")]
)
async def test_a_failed_dial_keeps_the_connection_and_is_not_a_try(
    monkeypatch: pytest.MonkeyPatch, failure: Exception
) -> None:
    handler, old, fresh = BawtHubHandler(), Recognizer(), Recognizer()
    async with handler.quest_manager:
        await connect(monkeypatch, handler, old)
        dials(failure, fresh)
        judge = AsyncMock(return_value=None)  # an unknown voice: one try a minute
        await unheard_sound(handler, judge)
        assert cast(Any, handler.stt_link.stt) is old
        await unheard_sound(handler, judge)
        assert cast(Any, handler.stt_link.stt) is fresh
        await handler.cleanup()


@pytest.mark.asyncio
@pytest.mark.parametrize("why", ["echo", "paused", "word"])
async def test_sound_that_needs_no_fresh_recognizer(
    monkeypatch: pytest.MonkeyPatch, why: str
) -> None:
    handler, old = BawtHubHandler(), Recognizer()
    async with handler.quest_manager:
        await connect(monkeypatch, handler, old, Recognizer())
        if why == "echo":
            monkeypatch.setattr(handler.barge_in, "reply_playing_at", lambda _: True)
        elif why == "paused":
            handler.paused = True
        judge = AsyncMock(return_value=0.9)
        if why == "word":  # it came while the voice was being checked

            def heard(*_: Any) -> float:
                old.received_words += 1
                return 0.9

            judge.side_effect = heard
        await unheard_sound(handler, judge)
        assert connections() == 1
        await handler.cleanup()


@pytest.mark.asyncio
async def test_words_said_while_the_recognizer_restarts_reach_the_same_turn(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    async with voice_call(monkeypatch) as call:
        call.say(HEARD)
        await call.until(lambda: call.transcript() == HEARD, "the first words")
        call.recognizer.go_silent()
        call.say("has the creature on it.")
        await asyncio.sleep(0.05)
        await call.recognizer.drop()
        await call.event("response.audio.done")
        assert call.bots.heard == [f"{HEARD} has the creature on it."]


@pytest.mark.asyncio
async def test_a_tv_in_the_silent_stretch_stays_out(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    async with voice_call(monkeypatch) as call:
        call.say(HEARD)
        await call.until(lambda: call.transcript() == HEARD, "the first words")
        call.recognizer.go_silent()
        call.recognizer.silent_pause = 0.0
        call.rest(0.8)
        call.say("buy one now", far=True)
        call.rest(0.8)
        call.say(MISSED)
        await call.event("response.audio.done")
        assert call.bots.heard == [f"{HEARD} {MISSED}"]


@pytest.mark.asyncio
async def test_a_silent_stretch_nobody_can_read_still_ends_the_turn(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    async with voice_call(monkeypatch) as call:
        call.say(HEARD)
        await call.until(lambda: call.transcript() == HEARD, "the first words")
        call.recognizer.go_silent()
        for _ in range(4):
            call.say(MISSED)
        del call.recognizer.words[len(HEARD.split()) :]  # it was music
        # One try mid-turn, and one by the deaf watch after six more seconds. Sound
        # that comes in during a reconnect counts for neither, and on a busy
        # machine that is seconds of it, so it goes on until both were made.
        await call.until(lambda: call.recognizer.calls == 3, "the second try")
        call.stop_talking()
        await call.event("response.audio.done")
        assert call.bots.heard == [HEARD]
        assert call.recognizer.calls == 3


class Recognizer:
    """A connection that keeps what it was sent and gives the words it is told."""

    provider = "moshi"
    delay_sec = 0.5

    def __init__(self, words: list[tuple[str, float]] | None = None) -> None:
        self.words = words or []
        self.last_word: STTWordMessage | None = None
        self.received_words = 0
        self.last_step_at = None
        self.pause_prediction = type("Pause", (), {"value": 1.0})()
        self.audio: list[np.ndarray] = []
        self.sent = asyncio.Event()
        self.read = asyncio.Event()  # the call is done with every word
        self.closes_after: int | None = None
        self.behind_sec = 0.0  # sound it was sent but hasn't got to

    @property
    def sent_samples(self) -> int:
        return sum(a.size for a in self.audio)

    @property
    def current_time(self) -> float:
        return self.sent_samples / SAMPLE_RATE - self.behind_sec

    async def send_audio(self, audio: np.ndarray) -> None:
        if len(self.audio) == self.closes_after:
            raise websockets.ConnectionClosedOK(None, None)
        self.audio.append(audio)

    async def shutdown(self) -> None:
        self.sent.set()

    async def __aiter__(self) -> AsyncIterator[STTWordMessage]:
        await self.sent.wait()
        for text, start in self.words:
            self.last_word = word(text, start)
            yield self.last_word
        self.read.set()
        await asyncio.Event().wait()


def word(text: str, start: float) -> STTWordMessage:
    return STTWordMessage(type="Word", text=text, start_time=start)


def frame(number: int) -> np.ndarray:
    """A loud frame that can be told from the others."""
    return np.full((1, SAMPLES_PER_FRAME), 3000 + number, dtype=np.int16)


async def talk(handler: BawtHubHandler, first: int, count: int) -> None:
    for number in range(first, first + count):
        await handler.receive((SAMPLE_RATE, frame(number)))


def numbers(stt: Recognizer) -> list[int]:
    """The frames it was sent, without the silence of a flush."""
    first = [audio_to_float32(a)[0] for a in stt.audio]
    return [round(float(value) * 32768) - 3000 for value in first if value]


async def connect(
    monkeypatch: pytest.MonkeyPatch, handler: BawtHubHandler, *stts: Recognizer
) -> None:
    monkeypatch.setattr("bawthub.stt_link.connect_stt", AsyncMock(side_effect=stts))
    monkeypatch.setattr(handler, "determine_pause", lambda: False)
    monkeypatch.setattr(handler, "detect_long_silence", AsyncMock())
    monkeypatch.setattr(handler.stt_link, "watch_deafness", lambda *_: None)
    await handler.stt_link.start_up()


def dials(*results: Recognizer | Exception) -> None:
    """What the next dials give."""
    cast(AsyncMock, stt_link.connect_stt).side_effect = results


def connections() -> int:
    return cast(AsyncMock, stt_link.connect_stt).await_count


async def reconnect(handler: BawtHubHandler) -> None:
    await handler.stt_link._reconnect()  # pyright: ignore[reportPrivateUsage]


async def reconnected(handler: BawtHubHandler) -> None:
    """Wait out the reconnect under way, if any, however slow the host is."""
    task = handler.stt_link.reconnect_task
    if task is not None:
        await asyncio.wait({task}, timeout=30)


@pytest.mark.asyncio
async def test_other_voices_and_the_reply_in_the_replay_are_judged_by_when_they_spoke(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    handler = BawtHubHandler()
    # Last word at 2.0 s, so the replay's 1.5 is 3.0 s into the call.
    fresh = Recognizer([("mine", 1.5), ("theirs", 3.5), ("lamp", 6.5), ("too", 9.5)])
    old = Recognizer()

    async def caller_only(word_sec: float, sound_end: float | None = None) -> bool:
        return not 4.5 < word_sec < 5.5

    monkeypatch.setattr(handler.voice_filter, "accept_word", caller_only)
    monkeypatch.setattr(handler, "playback_clock", handler.audio_received_sec)
    async with handler.quest_manager:
        await connect(monkeypatch, handler, old, fresh)
        await talk(handler, 0, 25)
        old.last_word = word("heard", 2.0)
        handler.barge_in.echo.add("lamp", 8.0)  # the bot said it at 8 s
        await talk(handler, 25, 300)
        # Its older words are still known after a long reply.
        handler.barge_in.echo.add("other", 26.0)
        await reconnect(handler)
        fresh.sent.set()
        await fresh.read.wait()
        assert handler.chatbot.chat_history[-1]["content"] == "mine too"
        assert handler.turn_word_secs == pytest.approx([3.0, 11.0], abs=FRAME_TIME_SEC)
        await handler.cleanup()


@pytest.mark.asyncio
async def test_the_replay_starts_just_before_the_last_word_and_joins_live_audio(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    handler, old, fresh = BawtHubHandler(), Recognizer(), Recognizer()
    async with handler.quest_manager:
        await connect(monkeypatch, handler, old, fresh)
        await talk(handler, 0, 50)
        old.last_word = word("heard", 20 * FRAME_TIME_SEC + REPLAY_LEAD_SEC)
        send = fresh.send_audio

        async def send_while_the_caller_talks(audio: np.ndarray) -> None:
            await send(audio)
            if len(fresh.audio) == 5:
                await talk(handler, 50, 3)

        monkeypatch.setattr(fresh, "send_audio", send_while_the_caller_talks)
        await reconnect(handler)
        await talk(handler, 53, 2)
        assert numbers(fresh) == list(range(20, 55))
        await handler.cleanup()


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("last", "again", "turn"),
    [
        # Read again as it was, with the end of the word before it.
        ("this", [("st", 0.2), ("This", 0.55), ("morning", 0.9)], "morning"),
        # Read differently, at the same time.
        ("this", [("his", 0.45), ("morning", 0.9)], "morning"),
        # Two words in one event, split the second time, and the other way round.
        ("shelf in", [("shelf", 0.5), ("in", 0.7), ("the", 0.9)], "the"),
        ("this", [("this morning", 0.5), ("and", 1.4)], "morning and"),
        # The caller really said it twice.
        ("no", [("no", 0.5), ("no", 0.8), ("stop", 1.2)], "no stop"),
        # Not read again at all.
        ("this", [("morning", 0.9), ("this", 1.4)], "morning this"),
    ],
)
async def test_the_last_word_read_again_is_not_said_twice(
    monkeypatch: pytest.MonkeyPatch,
    last: str,
    again: list[tuple[str, float]],
    turn: str,
) -> None:
    handler, old, fresh = BawtHubHandler(), Recognizer(), Recognizer(again)
    async with handler.quest_manager:
        await connect(monkeypatch, handler, old, fresh)
        await talk(handler, 0, 100)
        # A whole number of frames before the newest, so 0.5 is its time.
        old.last_word = word(last, 50 * FRAME_TIME_SEC + REPLAY_LEAD_SEC)
        await reconnect(handler)
        fresh.sent.set()
        await fresh.read.wait()
        assert handler.chatbot.chat_history[-1]["content"] == turn
        await handler.cleanup()


@pytest.mark.asyncio
async def test_a_connection_lost_early_in_its_replay_does_not_repeat_the_last_word(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """TASK-4758: it had only given the end of the word before that one."""
    handler, old, brief = BawtHubHandler(), Recognizer(), Recognizer()
    fresh = Recognizer([("this", 0.5), ("morning", 0.9)])
    async with handler.quest_manager:
        await connect(monkeypatch, handler, old, brief, fresh)
        await talk(handler, 0, 100)
        old.last_word = word("this", 50 * FRAME_TIME_SEC + REPLAY_LEAD_SEC)
        await reconnect(handler)
        brief.last_word = word("st", 0.0)
        await reconnect(handler)
        assert numbers(fresh) == list(range(50, 100))
        fresh.sent.set()
        await fresh.read.wait()
        assert handler.chatbot.chat_history[-1]["content"] == "morning"
        await handler.cleanup()


@pytest.mark.asyncio
async def test_a_replay_is_limited_and_never_goes_back_into_a_finished_turn(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    handler = BawtHubHandler()
    first, second, third = Recognizer(), Recognizer(), Recognizer()
    limit = int(REPLAY_MAX_SEC / FRAME_TIME_SEC)
    async with handler.quest_manager:
        await connect(monkeypatch, handler, first, second, third)
        await talk(handler, 0, limit + 100)
        await reconnect(handler)
        assert numbers(second) == list(range(100, limit + 100))

        await handler.stt_link.flush(cast(Any, second))
        handler.stt_link.end_of_flush_time = None
        await talk(handler, limit + 100, 10)
        await reconnect(handler)
        assert numbers(third) == list(range(limit + 100, limit + 110))
        await handler.cleanup()


@pytest.mark.asyncio
async def test_a_connection_lost_during_the_replay_is_replayed_again(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    handler = BawtHubHandler()
    first, second, third = Recognizer(), Recognizer(), Recognizer()
    second.closes_after = 5
    async with handler.quest_manager:
        await connect(monkeypatch, handler, first, second, third)
        await talk(handler, 0, 20)
        await reconnect(handler)
        await talk(handler, 20, 1)  # finds the connection gone
        await reconnected(handler)
        assert numbers(third) == list(range(21))
        await handler.cleanup()


@pytest.mark.asyncio
async def test_the_turn_waits_for_a_replay_but_not_for_a_stalled_one(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    handler, old, fresh = BawtHubHandler(), Recognizer(), Recognizer()
    link = handler.stt_link
    async with handler.quest_manager:
        await connect(monkeypatch, handler, old, fresh)
        await talk(handler, 0, 50)
        monkeypatch.setattr(Recognizer, "current_time", 0.0)
        await reconnect(handler)
        assert link.catching_up
        await link.flush(cast(Any, fresh))
        assert link.end_of_flush_time == pytest.approx(4.5)
        link._replay_deadline = 0.0  # pyright: ignore[reportPrivateUsage]
        assert not link.catching_up
        await handler.cleanup()
