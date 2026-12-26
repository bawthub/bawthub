# pyright: reportPrivateUsage=false
"""TASK-3782: the bot's own voice in the mic doesn't cut its reply; the caller does."""

import asyncio
import re
from dataclasses import dataclass
from types import SimpleNamespace
from typing import Any, cast
from unittest.mock import AsyncMock

import numpy as np
import pytest

from bawthub.constants import SAMPLE_RATE, SAMPLES_PER_FRAME
from bawthub.echo_match import LAG_AFTER_REPLY_SEC, EchoMatcher
from bawthub.handler import BawtHubHandler
from bawthub.voice_filter import ENROLL_SEC, VoiceFilter, VoiceProfile, loudest_part
from tests.call_reply import start_reply

REPLY: list[str] = re.findall(
    r"\S+",
    "Both: the clipboard on Samsung phones holds a pointer to the picture so when "
    "the app deletes its file the paste should stop working without any error",
)
START = 100.0  # playback time the first word ends
STEP = 0.35  # seconds per reply word


def at(word: str) -> float:
    return START + REPLY.index(word) * STEP


def matcher() -> EchoMatcher:
    m = EchoMatcher()
    for i, word in enumerate(REPLY):
        m.add(word + " ", START + i * STEP)
    return m


def test_a_prompt_answer_is_not_heard_during_the_reply() -> None:
    m = matcher()
    end = at(REPLY[-1])
    assert m.playing(end - 1.0, LAG_AFTER_REPLY_SEC)
    assert m.playing(end + 0.5, LAG_AFTER_REPLY_SEC)
    assert not m.playing(end + 1.0, LAG_AFTER_REPLY_SEC)
    assert m.playing(end + 1.0)


def test_echo_run_with_recognizer_mistakes_matches() -> None:
    m = matcher()
    t = at("pointer") + 0.4
    assert m.match("pointer", t)
    assert m.match("to", t + 0.35)
    assert m.match("the", t + 0.7)
    assert m.match("pitcher", t + 1.0)  # picture


def test_match_needs_the_moment_not_just_the_reply() -> None:
    m = matcher()
    assert not m.match("Samsung", at("Samsung") + 4)
    assert not m.match("error", at("Samsung"))
    assert not m.match("pizza", at("Samsung"))


def test_cut_in_words_only_match_inside_a_run() -> None:
    m = matcher()
    assert not m.match("stop", at("stop") + 0.3)
    assert m.match("should", at("should") + 0.3)
    assert m.match("stop", at("stop") + 0.3)
    assert m.command("stop", at("stop") + 0.3) is None
    assert m.command("Stop!", at("pointer")) == "stop"
    assert not m.match("the picture stop", at("picture") + 0.3)


def test_clipped_reply_word_is_not_a_cut_in() -> None:
    m = matcher()
    assert m.match("phones", at("phones") + 0.3)
    assert m.match("hold", at("holds") + 0.3)  # "holds"
    assert m.command("hold", at("holds") + 0.3) is None
    assert m.command("hold", at("error")) == "hold"


def test_quick_answer_with_the_last_word_is_not_echo() -> None:
    m = matcher()
    end = at("error")
    assert not m.match("error", end + 1.0)
    assert m.match("error", end + 0.4)


def test_words_cut_before_playing_never_match() -> None:
    m = matcher()
    m.cut(at("Samsung"))
    assert not m.match("phones", at("Samsung") + 0.3)


def test_loudest_part_keeps_the_loud_word() -> None:
    clip = np.full(SAMPLE_RATE * 2, 0.012, np.float32)
    clip[SAMPLE_RATE : SAMPLE_RATE + SAMPLE_RATE // 2] = 0.05
    loud = loudest_part(clip)
    assert abs(loud.size - SAMPLE_RATE // 2) < SAMPLE_RATE // 10
    assert loud.mean() > 0.045


# --- the handler -----------------------------------------------------------


def score_embedder(samples: np.ndarray) -> np.ndarray:
    """The test clip's level is the voice score it gets."""
    s = float(np.clip(samples.mean(), -1, 1))
    return np.array([s, np.sqrt(1 - s * s)], np.float32)


@dataclass
class Word:
    text: str
    start_time: float


class FakeSTT:
    def __init__(self, words: list[Word]) -> None:
        self.words = words
        self.pause_prediction = SimpleNamespace(value=0.0)  # "someone is talking"
        self.send_audio = AsyncMock()
        self.received_words = 0

    def __aiter__(self):
        async def gen():
            for w in self.words:
                yield w

        return gen()


class Call:
    """A call where the bot is mid-reply and the mic hears ``score``-like audio."""

    def __init__(
        self, monkeypatch: pytest.MonkeyPatch, score: float, *, profile: bool = True
    ) -> None:
        h = self.handler = BawtHubHandler()
        self.now = at("picture")
        h.playback_clock = lambda: self.now
        h.reply.audio_start = START
        h.reply.audio_end = at("error")
        h.chatbot.chat_history = [
            {"role": "user", "content": "hello"},
            {"role": "assistant", "content": " ".join(REPLY)},
        ]
        h.reply.over = False
        h.barge_in.echo = matcher()
        vf = VoiceFilter(embedder=score_embedder, store=cast(Any, None), threshold=0.35)
        if profile:
            vf.profile = VoiceProfile(np.array([1.0, 0.0], np.float32), ENROLL_SEC)
            vf.confirmed = True
        h.voice_filter = vf
        self.score = score
        for _ in range(int(3 / 0.08)):
            self._audio()
        self.stt = FakeSTT([])
        h.quest_manager.quests["stt"] = cast(
            Any, SimpleNamespace(get_nowait=lambda: self.stt)
        )
        monkeypatch.setattr(h, "determine_pause", lambda: False)
        monkeypatch.setattr(h, "detect_long_silence", AsyncMock())
        monkeypatch.setattr(h.quest_manager, "remove", AsyncMock())

    def _audio(self) -> None:
        h = self.handler
        h.n_samples_received += SAMPLES_PER_FRAME
        h.voice_filter.add_audio(
            h.audio_received_sec(),
            np.full(SAMPLES_PER_FRAME, self.score, np.float32),
        )

    async def sound(self) -> None:
        pcm = np.full((1, SAMPLES_PER_FRAME), self.score, np.float32)
        await self.handler.receive((SAMPLE_RATE, pcm))

    async def settle(self) -> None:
        task = self.handler.barge_in._cut_task
        if task is not None:
            await task

    async def word(self, text: str) -> None:
        h = self.handler
        start = h.audio_received_sec() - 0.3 - h.stt_link.input_offset_sec
        await self.handler.stt_loop(cast(Any, FakeSTT([Word(text, start)])))

    @property
    def cut(self) -> bool:
        return self.handler.chatbot.chat_history[-1]["role"] == "user"

    @property
    def said(self) -> str:
        last = self.handler.chatbot.chat_history[-1]
        return last["content"].strip() if last["role"] == "user" else ""


@pytest.mark.asyncio
@pytest.mark.parametrize("score", [0.10, 0.07, 0.08])
async def test_echo_mid_reply_neither_cuts_nor_transcribes(
    monkeypatch: pytest.MonkeyPatch, score: float
) -> None:
    """The 8:35 AM cut: echo opened the mic and scored 0.07-0.10."""
    call = Call(monkeypatch, score)
    await call.sound()
    await call.settle()
    assert not call.cut
    for text in ("pointer", "to", "the", "mumble"):  # one word misheard
        await call.word(text)
    assert not call.cut
    assert call.handler.words_heard == 0


@pytest.mark.asyncio
async def test_callers_voice_cuts_on_sound(monkeypatch: pytest.MonkeyPatch) -> None:
    call = Call(monkeypatch, 0.6)
    await call.sound()
    await call.settle()
    assert call.cut


@pytest.mark.asyncio
@pytest.mark.parametrize("text", ["Stop.", "wait", "No,"])
async def test_short_cut_in_over_echo_still_interrupts(
    monkeypatch: pytest.MonkeyPatch, text: str
) -> None:
    # A real "stop" over the bot's echo can score as low as the echo.
    call = Call(monkeypatch, 0.05)
    await call.sound()
    await call.settle()
    assert not call.cut
    await call.word(text)
    assert call.cut and call.said == text


@pytest.mark.asyncio
async def test_other_words_over_echo_need_less_voice(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    call = Call(monkeypatch, 0.25)
    await call.word("actually")
    assert call.cut and call.said == "actually"


@pytest.mark.asyncio
async def test_caller_repeating_the_bots_word_interrupts(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    call = Call(monkeypatch, 0.5)
    call.now = at("Samsung") + 0.8
    await call.word("Samsung?")
    assert call.cut and call.said == "Samsung?"


@pytest.mark.asyncio
async def test_no_voice_profile_echo_words_hold_the_cut(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    call = Call(monkeypatch, 0.1, profile=False)
    await call.sound()
    await asyncio.sleep(0.1)
    await call.word("pointer")  # lands while the sound is being checked
    await call.settle()
    assert not call.cut
    await call.word("pitch")  # misheard, right after echo
    assert not call.cut


@pytest.mark.asyncio
async def test_no_voice_profile_unexplained_sound_still_cuts(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    call = Call(monkeypatch, 0.1, profile=False)
    await call.sound()
    await call.settle()
    assert call.cut


def echo_level(call: Call, echo_db: float, mic_db: float) -> None:
    """The echo's words came in at ``echo_db``; the mic is at ``mic_db`` now."""
    h = call.handler
    for _ in range(3):
        h.barge_in.echo.heard_echo(call.now, echo_db, measured_until=call.now - 5)
    h.speaker_gate.peak_db = lambda start_sec, end_sec: mic_db


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("score", "mic_db", "cut"),
    [
        (0.18, -19.0, True),  # "Wait" the recognizer never reported
        (0.18, -38.0, False),  # echo alone
        (0.05, -19.0, False),  # a bang
        (0.27, -31.0, False),  # loud echo, a little over its loudest word
        (0.32, -31.0, True),  # a caller talking over loud echo
    ],
)
async def test_sound_well_above_the_echo_needs_less_voice(
    monkeypatch: pytest.MonkeyPatch, score: float, mic_db: float, cut: bool
) -> None:
    call = Call(monkeypatch, score)
    echo_level(call, -39.0, mic_db)
    await call.sound()
    await call.settle()
    assert call.cut is cut


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("loud_part", "mic_db", "cut"),
    [
        (0.18, -19.0, True),  # one short word far over the echo
        (0.05, -19.0, False),  # a bang
        (None, -19.0, False),  # too short to judge
        (0.18, -29.0, False),  # not far over the echo
    ],
)
async def test_short_word_outlasted_by_the_echo_is_judged_alone(
    monkeypatch: pytest.MonkeyPatch, loud_part: float | None, mic_db: float, cut: bool
) -> None:
    # The whole window sounds like the bot, which outlasts the word (TASK-3914).
    call = Call(monkeypatch, 0.0)

    async def score_loud_part(start_sec: float, end_sec: float) -> float | None:
        return loud_part

    monkeypatch.setattr(call.handler.voice_filter, "score_loud_part", score_loud_part)
    echo_level(call, -39.0, mic_db)
    await call.sound()
    await call.settle()
    assert call.cut is cut


def test_talking_over_echo_words_does_not_raise_the_echo_level() -> None:
    m = EchoMatcher()
    for until in (1.0, 2.0, 3.0):
        m.heard_echo(until, -39.0, measured_until=until)
    for until in (4.5, 5.0):  # the bot's own words, with a caller on top
        m.heard_echo(until, -19.0, measured_until=until)
    assert m.db_over_echo(-19.0, before=4.0) == pytest.approx(20.0)
    assert m.db_over_echo(-19.0) == pytest.approx(0.0)
    assert m.db_over_echo(-19.0, before=0.5) is None


@pytest.mark.asyncio
async def test_no_voice_profile_misheard_echo_is_ignored(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    call = Call(monkeypatch, 0.1, profile=False)
    echo_level(call, -39.0, -38.0)
    await call.word("bars")
    await call.word("and")
    assert not call.cut
    await call.word("actually")  # nobody mishears for this long: a person
    assert call.cut and call.said == "actually"


@pytest.mark.asyncio
@pytest.mark.parametrize(("text", "mic_db"), [("banana", -28.0), ("stop", -38.0)])
async def test_no_voice_profile_loud_or_cut_in_word_interrupts(
    monkeypatch: pytest.MonkeyPatch, text: str, mic_db: float
) -> None:
    call = Call(monkeypatch, 0.1, profile=False)
    echo_level(call, -39.0, mic_db)
    await call.word(text)
    assert call.cut and call.said == text


@pytest.mark.asyncio
async def test_partial_text_spots_echo_and_cut_in_words(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    # Vosk publishes words only when the utterance ends.
    call = Call(monkeypatch, 0.1, profile=False)
    await call.handler.barge_in.partial_over_reply("a pointer to")
    await call.sound()
    await call.settle()
    assert not call.cut
    await call.handler.barge_in.partial_over_reply("a pointer to stop")
    assert call.cut


@pytest.mark.asyncio
async def test_word_during_a_sound_cut_joins_the_new_turn(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    call = Call(monkeypatch, 0.6)
    await call.sound()
    await asyncio.gather(call.settle(), call.word("hello"))
    assert call.cut and call.said == "hello"


@pytest.mark.asyncio
async def test_reply_words_are_timed_from_their_audio() -> None:
    from bawthub.tts import TTSAudioChunk
    from bawthub.tts.base_provider import TTSWordTiming

    h = BawtHubHandler()
    h.chatbot.chat_history = [{"role": "assistant", "content": ""}]
    clock = [50.0]
    h.playback_clock = lambda: clock[0]

    async def chunks():
        yield TTSAudioChunk(pcm=[0.0] * SAMPLE_RATE, sample_rate=SAMPLE_RATE)
        yield TTSWordTiming(text="first", start_s=0.2, stop_s=0.5)
        clock[0] = 60.0  # a tool run
        yield TTSWordTiming(text="second", start_s=1.0, stop_s=1.4)
        yield TTSAudioChunk(pcm=[0.0] * SAMPLE_RATE, sample_rate=SAMPLE_RATE)

    await h._tts_loop(cast(Any, chunks()), start_reply(h))
    got = [(s.word, round(s.play_at, 2)) for s in h.barge_in.echo._spoken]
    assert got == [("first", 50.5), ("second", 60.4)]


# --- TASK-3811: talking over a reply that used to be ignored ----------------


def reply_just_started(call: Call, seconds: float) -> None:
    h = call.handler
    h.reply.audio_start = call.now - seconds
    h.reply.audio_input_sec = h.audio_received_sec() - seconds


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("score", "cut"), [(0.6, True), (0.39, False), (0.2, False), (0.08, False)]
)
async def test_only_a_clear_voice_cuts_a_reply_that_just_started(
    monkeypatch: pytest.MonkeyPatch, score: float, cut: bool
) -> None:
    call = Call(monkeypatch, score)
    echo_level(call, -39.0, -20.0)  # loud enough to cut later in the reply
    reply_just_started(call, 1.0)
    await call.sound()
    await call.settle()
    assert call.cut is cut


@pytest.mark.asyncio
async def test_talking_before_the_reply_does_not_cut_its_start(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    call = Call(monkeypatch, 0.6)
    call.score = 0.03
    for _ in range(int(1 / 0.08)):
        call._audio()
    reply_just_started(call, 0.9)
    await call.sound()
    await call.settle()
    assert not call.cut


@pytest.mark.asyncio
async def test_no_voice_profile_keeps_the_start_of_reply_grace(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    call = Call(monkeypatch, 0.6, profile=False)
    reply_just_started(call, 1.0)
    await call.sound()
    await call.settle()
    assert not call.cut


@pytest.mark.asyncio
async def test_short_word_already_over_when_the_pause_score_moves_still_cuts(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    call = Call(monkeypatch, 0.6)
    h = call.handler
    h.speaker_gate._word_levels.extend([-10.0] * 5)
    h.speaker_gate._last_accept_sec = h.audio_received_sec()
    call.stt.pause_prediction.value = 1.0
    for _ in range(8):
        await call.sound()
    call.score = 0.0
    for _ in range(9):  # 0.7 s of quiet before the score catches up
        await call.sound()
    assert not call.cut
    call.stt.pause_prediction.value = 0.2
    await call.sound()
    await call.settle()
    assert call.cut


@pytest.mark.asyncio
@pytest.mark.parametrize("ends", [False, True])
async def test_ignored_talking_logs_one_reason(
    monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture, ends: bool
) -> None:
    caplog.set_level("INFO")
    call = Call(monkeypatch, 0.6)
    call.stt.pause_prediction.value = 1.0
    for _ in range(8 if ends else 40):
        await call.sound()
    if ends:
        call.now = at("error") + 1.0
        await call.sound()
    await asyncio.gather(*call.handler.barge_in._missed_tasks)
    lines = [r.getMessage() for r in caplog.records if "not acted on" in r.getMessage()]
    assert len(lines) == 1
    assert "the recognizer heard no speech" in lines[0]
    assert ("ended first" in lines[0]) is ends
    assert "mic level 0.600, voice score 0.60" in lines[0]


@pytest.mark.asyncio
async def test_talking_that_cuts_logs_no_miss(
    monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    caplog.set_level("INFO")
    call = Call(monkeypatch, 0.6)
    for _ in range(3):
        await call.sound()
        await call.settle()
    for _ in range(40):
        await call.sound()
    assert call.cut
    assert "not acted on" not in caplog.text


@pytest.mark.asyncio
async def test_waiting_reply_holds_while_the_caller_talks(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    call = Call(monkeypatch, 0.6)
    h = call.handler
    await call.sound()
    assert h.barge_in.hold_for_caller()
    call.now += 4.1  # steady noise can't hold it forever
    await call.sound()
    assert not h.barge_in.hold_for_caller()
    call.score = 0.0
    for _ in range(11):
        await call.sound()
    assert not h.barge_in.hold_for_caller()
    assert h.barge_in._held_since is None
