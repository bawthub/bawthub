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
from bawthub.speaker_level_gate import SpeakerLevelGate
from bawthub.voice_filter import (
    ENROLL_SEC,
    WORD_BEFORE_SEC,
    VoiceFilter,
    VoiceProfile,
    loudest_part,
)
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
    assert not m.match("holds", at("Samsung") + 0.3)
    assert m.match("phones", at("Samsung") + 0.3)  # begun as the sound stopped


@pytest.mark.parametrize(
    ("text", "after"),
    [
        ("phones holds a pointer. I also", "I also"),
        ("phones holds a printer. I also", "I also"),  # misheard
        ("mumble holds a pointer. I also", "I also"),
        ("phones holds... Was it raining there", "Was it raining there"),
        ("phones holds a pointer", ""),
        ("Was it raining there", ""),
    ],
)
def test_what_follows_the_replys_words(text: str, after: str) -> None:
    assert matcher().after_echo(text, at("phones") + 0.3)[0] == after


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
        self.sent_samples, self.current_time = 0, 0.0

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
async def test_a_misheard_word_right_after_echo_does_not_cut(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """TASK-4565: a new bot's first line, cut by a word of its own misheard."""
    call = Call(monkeypatch, 0.25)
    await call.word("pointer")  # the reply's own word, heard back
    await call.word("bars")
    assert not call.cut


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("score", "mic_db", "text"),
    [(0.4, -38.0, "banana"), (0.25, -28.0, "banana"), (0.25, -38.0, "stop")],
    ids=["their voice", "louder than the echo", "a cut-in word"],
)
async def test_the_caller_right_after_echo_still_interrupts(
    monkeypatch: pytest.MonkeyPatch, score: float, mic_db: float, text: str
) -> None:
    call = Call(monkeypatch, score)
    echo_level(call, -39.0, mic_db)
    await call.word(text)
    assert call.cut and call.said == text


@pytest.mark.asyncio
async def test_a_caller_who_keeps_talking_after_echo_interrupts(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    call = Call(monkeypatch, 0.25)
    echo_level(call, -39.0, -38.0)
    for text in ("banana", "bread"):
        await call.word(text)
        assert not call.cut
    await call.word("actually")
    assert call.cut


async def talk_over(call: Call, words: list[str], *echoed: str) -> None:
    """The mic hears ``echoed`` from the bot; then the caller's voice is in it."""
    for text in echoed:
        call.now = at(text) + 0.3
        await call.word(text)
    assert not call.cut
    call.handler.voice_filter.score_over_playback = AsyncMock(return_value=0.5)
    for text in words:
        call.now += STEP
        await call.word(text)


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "words",
    [
        ["phones", "holds", "Actually,", "the garden"],
        ["phones holds. Actually, the garden"],
        ["phones", "holds a pointer. Actually,", "the garden"],
        ["phones", "holds", "a", "pointer", "to", "the picture. Actually, the garden"],
    ],
    ids=["word by word", "in one result", "a short word between", "short words alone"],
)
async def test_bots_last_words_do_not_start_the_callers_message(
    monkeypatch: pytest.MonkeyPatch, words: list[str]
) -> None:
    """TASK-4566: they scored as the caller, whose voice came right after them."""
    call = Call(monkeypatch, 0.05)
    await talk_over(call, words, "clipboard", "on", "Samsung")
    assert call.said == "Actually, the garden"


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("echoed", "words"),
    [
        (["Samsung"], ["phones", "are", "bad"]),
        (["clipboard", "on", "Samsung"], ["Samsung", "phones", "holds"]),
        (["on", "Samsung", "phones", "holds"], ["a", "question", "please"]),
        (["on", "Samsung", "phones", "holds"], ["a", "to", "do"]),
        (["app", "deletes", "its"], ["files", "are", "gone"]),
        (["the", "paste", "should"], ["stop", "working"]),
    ],
    ids=[
        "no run",
        "repeating the bot",
        "a short word",
        "two short words",
        "nearly the word",
        "a cut-in",
    ],
)
async def test_the_callers_words_after_echo_are_all_kept(
    monkeypatch: pytest.MonkeyPatch, echoed: list[str], words: list[str]
) -> None:
    call = Call(monkeypatch, 0.05)
    await talk_over(call, words, *echoed)
    assert call.said == " ".join(words)


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("around", "close", "said"),
    [
        (0.6, 0.2, "banana split please"),
        (0.6, 0.0, "split please"),  # the bot's, just before the caller began
        (0.1, 0.2, "split please"),
    ],
)
async def test_first_word_turned_away_is_judged_again_after_the_next(
    monkeypatch: pytest.MonkeyPatch,
    caplog: pytest.LogCaptureFixture,
    around: float,
    close: float,
    said: str,
) -> None:
    """TASK-4566: too little of the caller was in yet when it was judged."""
    caplog.set_level("DEBUG")
    call = Call(monkeypatch, 0.05)
    h = call.handler
    h.voice_filter.score_over_playback = AsyncMock(
        side_effect=[0.0, 0.5, around, close, 0.5]
    )
    first_sec = h.audio_received_sec() - 0.3
    await call.word("banana")
    assert not call.cut
    for text in ("split", "please"):
        for _ in range(3):
            call._audio()
        await call.word(text)
    assert call.said == said
    # The re-read of the turn starts from its first word.
    assert (h.turn_word_secs[0] == pytest.approx(first_sec)) == ("banana" in said)
    # TASK-4758: a turned-away word may be a bystander's; the log never holds it.
    assert "Ignoring another voice over the reply" in caplog.text
    assert "Turned-away word" in caplog.text
    if "banana" not in said:
        assert "banana" not in caplog.text


@pytest.mark.asyncio
async def test_a_word_turned_away_long_before_stays_out(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    call = Call(monkeypatch, 0.05)
    call.handler.voice_filter.score_over_playback = AsyncMock(
        side_effect=[0.0, 0.5, 0.6, 0.6]
    )
    await call.word("banana")
    for _ in range(25):
        call._audio()
    await call.word("split")
    assert call.said == "split"


@pytest.mark.asyncio
async def test_the_callers_words_after_the_bots_in_one_result_are_not_lost(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    call = Call(monkeypatch, 0.05)
    for text in ("clipboard", "on", "Samsung"):
        call.now = at(text) + 0.3
        await call.word(text)
    call.handler.voice_filter.score_over_playback = AsyncMock(
        side_effect=[0.0, 0.5, 0.6, 0.2]
    )
    call.now += STEP
    await call.word("phones. Can we eat some")
    await call.word("banana")
    assert call.said == "Can we eat some banana"


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "echoed", [(), ("clipboard", "on", "Samsung")], ids=["no run", "in a run"]
)
@pytest.mark.parametrize(
    ("around", "close", "said"),
    [
        (0.6, 0.2, "I also had a question"),
        (0.0, 0.0, "had a question"),  # the bot's own words, misheard
    ],
    ids=["the caller's", "the bot's"],
)
async def test_the_callers_words_ending_a_mostly_echo_result_are_judged_again(
    monkeypatch: pytest.MonkeyPatch,
    echoed: tuple[str, ...],
    around: float,
    close: float,
    said: str,
) -> None:
    """TASK-4569: dropping the bot's words took the caller's first ones along."""
    call = Call(monkeypatch, 0.05)
    for text in echoed:
        call.now = at(text) + 0.3
        await call.word(text)
    call.now = at("phones") + 0.3
    score = AsyncMock(side_effect=[0.0, 0.5, around, close, 0.5, 0.5])
    call.handler.voice_filter.score_over_playback = score
    chunk_sec = call.handler.audio_received_sec() - 0.3
    await call.word("phones holds a pointer. I also")
    assert not call.cut
    for text, frames in (("had", 30), ("a question", 5)):
        for _ in range(frames):
            call._audio()
        call.now += frames * SAMPLES_PER_FRAME / SAMPLE_RATE
        await call.word(text)
    assert call.said == said
    # Judged where those words were said, after the bot's, not where the result
    # began.
    around_window = score.await_args_list[2].args
    assert around_window[0] + WORD_BEFORE_SEC > chunk_sec + 2 * STEP


def test_a_number_written_in_digits_carries_on_the_reply() -> None:
    m = EchoMatcher()
    for i, word in enumerate("she lived there for thirty years".split()):
        m.add(word, START + i * STEP)
    for i, word in enumerate(["she", "lived", "there"]):
        m.judged(echo_words=len(m.match(word, START + i * STEP + 0.3)))
    left = m.after_own_words("for 30 years. Actually, no", START + 3 * STEP + 0.3)
    assert left == ("Actually, no", False)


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
@pytest.mark.parametrize(
    ("after_sec", "said"), [(0.5, ""), (1.2, "brother")], ids=["echo tail", "later"]
)
async def test_no_voice_profile_words_after_the_cut_are_not_echo(
    monkeypatch: pytest.MonkeyPatch, after_sec: float, said: str
) -> None:
    """TASK-4569: a cut reply stops sounding, so what follows is the caller."""
    call = Call(monkeypatch, 0.1, profile=False)
    echo_level(call, -39.0, -38.0)
    await call.handler.interrupt_bot()
    frames = round(after_sec * SAMPLE_RATE / SAMPLES_PER_FRAME)
    for _ in range(frames):
        call._audio()
    call.now += frames * SAMPLES_PER_FRAME / SAMPLE_RATE
    await call.word("brother")
    assert call.said == said


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "text",
    ["phones holds a pointer. I also", "phones holds... I have a question"],
    ids=["mostly echo", "mostly the caller"],
)
@pytest.mark.parametrize("mic_db", [-28.0, -38.0], ids=["louder", "no louder"])
async def test_no_voice_profile_loudness_is_judged_where_the_callers_words_are(
    monkeypatch: pytest.MonkeyPatch, text: str, mic_db: float
) -> None:
    """TASK-4569: "on the island... I have a question" was judged at "on"."""
    call = Call(monkeypatch, 0.1, profile=False)
    call.now = at("phones") + 0.3
    echo_level(call, -39.0, -38.0)
    began = call.handler.audio_received_sec() - 0.3
    # The sound rises only once the caller starts, after the bot's words.
    call.handler.speaker_gate.peak_db = lambda start_sec, end_sec: (
        mic_db if end_sec > began + 0.6 + STEP / 2 else -38.0
    )
    await call.word(text)
    # A whole sentence is a person, however quiet.
    kept = mic_db > -38.0 or text.endswith("question")
    assert call.cut == kept
    assert call.said == (text[text.index("I ") :] if kept else "")


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("text", "said"),
    [
        ("phones holds... Was it raining there", "Was it raining there"),
        ("Was it raining there", "Was it raining there"),
        ("proof in", ""),
        ("phones holds... proof in", ""),
    ],
    ids=["after the bot's", "alone", "misheard", "misheard after the bot's"],
)
async def test_no_voice_profile_a_quiet_sentence_is_not_misheard_echo(
    monkeypatch: pytest.MonkeyPatch, text: str, said: str
) -> None:
    """TASK-4569: a sentence in one result counted as one misheard word."""
    call = Call(monkeypatch, 0.1, profile=False)
    call.now = at("phones") + 0.3
    echo_level(call, -39.0, -38.0)
    await call.word(text)
    assert call.said == said


@pytest.mark.asyncio
@pytest.mark.parametrize("begun_sec", [0.05, -0.1], ids=["begun", "about to"])
async def test_a_word_the_cut_stopped_partway_is_still_the_bots(
    monkeypatch: pytest.MonkeyPatch, begun_sec: float
) -> None:
    """TASK-4569: "on the island. I also" was kept whole: "island" was forgotten."""
    call = Call(monkeypatch, 0.1, profile=False)
    echo_level(call, -39.0, -38.0)
    for text in ("holds", "a", "pointer"):
        call.now = at(text) + 0.3
        await call.word(text)
    assert not call.cut
    call.now = at("picture") - STEP + begun_sec
    await call.handler.interrupt_bot()
    echo_level(call, -39.0, -28.0)
    call.now += 0.3
    await call.word("to the picture. I also")
    assert call.said == "I also"


@pytest.mark.asyncio
@pytest.mark.parametrize("profile", [True, False], ids=["known voice", "no voice"])
@pytest.mark.parametrize("quiet_db", [0.0, 25.0], ids=["the caller", "a TV"])
@pytest.mark.parametrize("earlier", ["", "Actually,"], ids=["alone", "rescued"])
async def test_the_level_gate_judges_the_callers_words_not_the_bots_before_them(
    monkeypatch: pytest.MonkeyPatch, profile: bool, quiet_db: float, earlier: str
) -> None:
    """TASK-4569: the quiet echo a result began with got the caller's part dropped."""
    call = Call(monkeypatch, 0.05, profile=profile)
    h = call.handler
    for text in ("the", "clipboard", "on"):
        call.now = at(text) + 0.3
        await call.word(text)
    assert not call.cut
    for _ in range(3):
        h.barge_in.echo.heard_echo(call.now, -60.0, measured_until=call.now - 5)
    h.voice_filter.score_over_playback = AsyncMock(return_value=0.5)
    call.now = at("Samsung") + 0.3
    if earlier:  # turned away at first, and rescued by the result below
        h.barge_in._turned_away = [(earlier, h.audio_received_sec() - 0.6)]
    began = h.audio_received_sec() - 0.3

    def hear(start_sec: float, end_sec: float, level_db: float) -> None:
        for end in np.arange(start_sec + 0.02, end_sec, 0.02):
            h.speaker_gate.add_frame(
                float(end), np.full(480, 10 ** (level_db / 20), np.float32)
            )

    # The caller spoke earlier; then echo alone, until they cut in.
    h.speaker_gate = SpeakerLevelGate(margin_db=15)
    hear(began - 2.6, began - 2.0, -20.0)
    assert h.speaker_gate.accept_word(began - 2.3)
    hear(began - 2.0, began + 3 * STEP, -55.0)
    hear(began + 3 * STEP, began + 3.0, -20.0 - quiet_db)
    await call.word("Samsung phones holds. I also")
    assert call.said == ("" if quiet_db else f"{earlier} I also".strip())


@pytest.mark.asyncio
async def test_no_voice_profile_quiet_words_after_a_kept_one_are_the_callers(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """TASK-4569: "A coal [fire] was crackling" lost its quiet word."""
    call = Call(monkeypatch, 0.1, profile=False)
    echo_level(call, -39.0, -28.0)
    await call.word("banana")  # well over the echo: cuts the reply
    assert call.cut
    call.handler.speaker_gate.peak_db = lambda start_sec, end_sec: -38.0
    for _ in range(4):
        call._audio()
    call.now += 4 * SAMPLES_PER_FRAME / SAMPLE_RATE
    await call.word("fire")
    assert call.said == "banana fire"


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
