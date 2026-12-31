"""Endpointing / turn-gate guards for BawtHubHandler.determine_pause (TASK-298).

determine_pause() decides when one user utterance ends. The old version ended a
turn the instant the pause-score EMA crossed the threshold, so natural
inter-word gaps and single stray words chopped one utterance into many turns
(and each fragment spawned its own LLM response). These tests pin the new
guards: a turn only ends with enough committed speech AND a sustained pause,
and never while a turn is already in flight.
"""

from dataclasses import dataclass, replace
from types import SimpleNamespace
from typing import Any, cast

import pytest

from bawthub.constants import (
    FRAME_TIME_SEC,
    MIN_SILENCE_BEFORE_PAUSE_SEC,
    MIN_SPEECH_SEC,
    PAUSE_ATTACK_TIME,
    PAUSE_RELEASE_TIME,
    PAUSE_THRESHOLD,
    SAMPLE_RATE,
)
from bawthub.handler import BawtHubHandler
from bawthub.quest_manager import Quest
from bawthub.stt.exponential_moving_average import ExponentialMovingAverage


@dataclass(frozen=True)
class PauseCase:
    pause_score: float
    silence_sec: float
    speech_sec: float
    word_count: int
    state: str = "user_speaking"
    turn_in_flight: bool = False


class StubQuest(Quest[SimpleNamespace]):
    def __init__(self, stt: SimpleNamespace) -> None:
        self.stt = stt

    def get_nowait(self) -> SimpleNamespace:
        return self.stt


def _make_handler(case: PauseCase) -> BawtHubHandler:
    """Build a handler with a fake STT wired so determine_pause() sees the
    requested pause score / silence / committed-speech conditions."""
    handler = BawtHubHandler()

    # Drive audio_received_sec(): speech_sec of audio has been received since the
    # user turn started at t=0.
    handler.n_samples_received = int(case.speech_sec * SAMPLE_RATE)
    handler.user_turn_started_sec = 0.0
    handler.user_turn_word_count = case.word_count
    handler.reply.over = not case.turn_in_flight

    # time_since_last_message = stt.sent_samples / sr - stt_last_message_time
    fake_stt = SimpleNamespace(
        pause_prediction=SimpleNamespace(value=case.pause_score),
        sent_samples=int(case.speech_sec * SAMPLE_RATE),
        received_words=0,
    )
    handler.stt_link.last_message_time = case.speech_sec - case.silence_sec

    # The `stt` property reads quest_manager.quests["stt"].get_nowait().
    handler.quest_manager.quests["stt"] = StubQuest(fake_stt)

    if case.state == "user_speaking":
        handler.chatbot.chat_history = [{"role": "user", "content": "hello there"}]
    elif case.state == "bot_speaking":
        handler.chatbot.chat_history = [{"role": "assistant", "content": "hi"}]
    elif case.state == "waiting_for_user":
        handler.chatbot.chat_history = []
    else:  # pragma: no cover - guard against typos
        raise ValueError(case.state)

    return handler


_GOOD = PauseCase(
    pause_score=PAUSE_THRESHOLD + 0.1,
    silence_sec=MIN_SILENCE_BEFORE_PAUSE_SEC + 0.2,
    speech_sec=MIN_SPEECH_SEC + 0.5,
    word_count=3,
)


def test_ends_turn_on_sustained_pause_with_enough_speech():
    assert _make_handler(_GOOD).determine_pause() is True


def test_no_end_when_pause_score_below_threshold():
    # The bug: a low/mid pause score should never end a turn.
    assert (
        _make_handler(
            replace(_GOOD, pause_score=PAUSE_THRESHOLD - 0.1)
        ).determine_pause()
        is False
    )


def test_no_end_on_brief_inter_word_gap():
    # High pause score but the silence isn't sustained -> mid-utterance gap.
    assert (
        _make_handler(
            replace(_GOOD, silence_sec=MIN_SILENCE_BEFORE_PAUSE_SEC - 0.1)
        ).determine_pause()
        is False
    )


def test_no_end_on_single_stray_word():
    # Sustained pause, but essentially no committed speech (the "So"/"Hello"
    # fragment case): word count and duration both below the minimum.
    assert (
        _make_handler(replace(_GOOD, word_count=0, speech_sec=0.05)).determine_pause()
        is False
    )


def test_turn_in_flight_blocks_new_pause():
    # The turn gate: even a perfect end-of-turn signal is ignored while a
    # response is already generating/speaking.
    assert _make_handler(replace(_GOOD, turn_in_flight=True)).determine_pause() is False


@pytest.mark.parametrize("state", ["bot_speaking", "waiting_for_user"])
def test_only_ends_turn_while_user_speaking(state: str):
    assert _make_handler(replace(_GOOD, state=state)).determine_pause() is False


def test_paused_blocks_vad_end_of_turn():
    # TASK-2265 — while paused, VAD must not capture a turn (only Send-now /
    # typed prompts may); otherwise the phase sticks at "captured".
    handler = _make_handler(_GOOD)
    handler.paused = True
    assert handler.determine_pause() is False


# ── TASK-2612: a mid-sentence pause waits longer before ending the turn ──

from bawthub.constants import MIN_SILENCE_INCOMPLETE_SEC  # noqa: E402
from bawthub.turn_end import ends_sentence  # noqa: E402


@pytest.mark.parametrize(
    "word,expected",
    [
        ("question.", True),
        ("sure?", True),
        ("now!", True),
        ('said."', True),
        ("", True),
        ("the", False),
        ("from,", False),
        ("the…", False),
        ("uh...", False),
        ('the..."', False),
        ("the…”", False),
    ],
)
def test_ends_sentence(word: str, expected: bool) -> None:
    assert ends_sentence(word) is expected


def test_mid_sentence_pause_needs_the_longer_silence() -> None:
    short = replace(_GOOD, silence_sec=MIN_SILENCE_BEFORE_PAUSE_SEC + 0.2)
    long = replace(_GOOD, silence_sec=MIN_SILENCE_INCOMPLETE_SEC + 0.2)
    for case, last, expected in [
        (short, "kitchen", False),
        (long, "kitchen", True),
        (short, "done.", True),
    ]:
        handler = _make_handler(case)
        handler.stt_link.punctuates = True
        handler.user_turn_last_word = last
        assert handler.determine_pause() is expected


def test_short_punctuated_turn_needs_the_longer_silence() -> None:
    # TASK-2963: "I." after a breath mid-sentence must not end the turn.
    short = replace(_GOOD, silence_sec=MIN_SILENCE_BEFORE_PAUSE_SEC + 0.2)
    for words, expected in [(1, False), (2, False), (3, True)]:
        handler = _make_handler(replace(short, word_count=words))
        handler.stt_link.punctuates = True
        handler.user_turn_last_word = " I."
        assert handler.determine_pause() is expected


def test_unpunctuated_stt_keeps_the_ordinary_cutoff() -> None:
    # Vosk sends bare words (" yes"); without punctuation there is no
    # completeness signal, so a finished answer must not wait the longer window.
    handler = _make_handler(
        replace(_GOOD, silence_sec=MIN_SILENCE_BEFORE_PAUSE_SEC + 0.3)
    )
    handler.stt_link.punctuates = False  # As for the Vosk provider.
    handler.user_turn_last_word = " yes"
    assert handler.determine_pause() is True


def test_fresh_punctuating_call_holds_its_first_unpunctuated_phrase() -> None:
    # Default provider (Moshi) punctuates: no punctuation seen yet, but a bare
    # mid-sentence word still gets the longer window.
    handler = _make_handler(
        replace(_GOOD, silence_sec=MIN_SILENCE_BEFORE_PAUSE_SEC + 0.3)
    )
    assert handler.stt_link.punctuates is True
    handler.user_turn_last_word = " the"
    assert handler.determine_pause() is False


@pytest.mark.parametrize(
    ("said", "ends"), [("buy milk send it", True), ("buy milk", False)]
)
def test_send_keyword_needs_no_full_stop_to_end_the_turn(said: str, ends: bool):
    # TASK-4094: an engine that writes punctuation hears "send it" without one;
    # the keyword itself says the caller is done.
    handler = _make_handler(_GOOD)
    handler.stt_link.punctuates = True
    handler.user_turn_last_word = said.split()[-1]
    handler.review.keyword = "send it"
    handler.chatbot.chat_history = [{"role": "user", "content": said}]
    assert handler.determine_pause() is ends


# ── TASK-4142: a long sentence with a thinking pause arrives whole ──

from bawthub.constants import (  # noqa: E402
    MIN_SILENCE_UNFINISHED_SEC,
    VOICE_WITHOUT_WORDS_MAX_SEC,
)
from bawthub.turn_end import leaves_unfinished  # noqa: E402


@pytest.mark.parametrize(
    ("last", "expected"),
    [
        (" a", True),
        (" get the", True),
        (" because,", True),
        (" The...", True),
        (" a.", False),
        (" to", False),
        (" kitchen", False),
        ("", False),
    ],
)
def test_leaves_unfinished(last: str, expected: bool) -> None:
    assert leaves_unfinished(last) is expected


def test_a_dangling_word_waits_for_the_rest_of_the_sentence() -> None:
    # "...any way to actually get a" was sent after 2 s of thinking.
    for silence, expected in [
        (MIN_SILENCE_UNFINISHED_SEC - 0.5, False),
        (MIN_SILENCE_UNFINISHED_SEC + 0.2, True),
    ]:
        handler = _make_handler(replace(_GOOD, silence_sec=silence, speech_sec=10.0))
        handler.user_turn_last_word = " a"
        assert handler.determine_pause() is expected


def test_the_turn_stays_open_while_the_callers_voice_is_heard() -> None:
    # The recognizer wrote nothing, but the mic is still at the caller's level.
    for extra, expected in [(0.2, False), (VOICE_WITHOUT_WORDS_MAX_SEC + 0.2, True)]:
        silence = MIN_SILENCE_BEFORE_PAUSE_SEC + extra
        handler = _make_handler(replace(_GOOD, silence_sec=silence, speech_sec=10.0))
        handler.user_turn_last_word = " done."
        handler.review.caller_voice_in_last = lambda _s: True  # type: ignore[method-assign]
        # A fresh connection was already tried.
        handler.stt_link.retry_silence = lambda: False  # type: ignore[method-assign]
        assert handler.determine_pause() is expected


@pytest.mark.parametrize(
    ("last_word", "silence_sec", "prepares"),
    [
        # TASK-4671: preparing takes most of the shortest pause.
        ("lights.", 0.1, True),
        # An unfinished sentence waits longer, so it is prepared later.
        ("lights", 1.0, False),
        ("lights", 1.6, True),
    ],
)
def test_the_turn_is_prepared_shortly_before_the_pause_ends_it(
    last_word: str, silence_sec: float, prepares: bool
) -> None:
    """TASK-4250."""
    handler = _make_handler(replace(_GOOD, silence_sec=silence_sec, word_count=5))
    handler.user_turn_last_word = last_word
    asked: list[bool] = []
    handler.review.prepare = lambda: asked.append(True)  # type: ignore[method-assign]
    stt = handler.stt_link.stt
    assert stt is not None
    handler._prepare_near_pause(stt)  # pyright: ignore[reportPrivateUsage]
    assert bool(asked) is prepares
    assert handler.determine_pause() is False


@pytest.mark.parametrize(
    ("quiet", "punctuates", "prepares"),
    [(True, True, True), (False, True, False), (True, False, False)],
)
def test_quiet_prepares_a_turn_whose_last_word_is_not_written_yet(
    quiet: bool, punctuates: bool, prepares: bool
) -> None:
    """TASK-4671: "a crow and a" looks unfinished until "raven?" is written."""
    handler = _make_handler(replace(_GOOD, silence_sec=0.3, word_count=5))
    handler.user_turn_last_word = "a"
    handler.stt_link.punctuates = punctuates
    handler.review.quiet_since = lambda _start: quiet  # type: ignore[method-assign]
    asked: list[bool] = []
    handler.review.prepare = lambda: asked.append(True)  # type: ignore[method-assign]
    stt = cast(Any, handler.stt_link.stt)
    stt.pause_prediction.value = 0.0
    handler._prepare_near_pause(stt)  # pyright: ignore[reportPrivateUsage]
    assert bool(asked) is prepares
    assert handler.determine_pause() is False


@pytest.mark.parametrize(("steps_of_silence", "prepares"), [(0, False), (1, True)])
def test_a_turn_still_arriving_word_by_word_is_not_prepared(
    steps_of_silence: int, prepares: bool
) -> None:
    """TASK-4502: Vosk sends the words of a stretch together, over a second after
    the first was said, and only then reports the pause."""
    handler = _make_handler(replace(_GOOD, silence_sec=1.5, word_count=2))
    asked: list[bool] = []
    handler.review.prepare = lambda: asked.append(True)  # type: ignore[method-assign]
    score = ExponentialMovingAverage(PAUSE_ATTACK_TIME, PAUSE_RELEASE_TIME, 0.0)
    for _ in range(steps_of_silence):
        score.update(dt=FRAME_TIME_SEC, new_value=1.0)
    stt = cast(Any, handler.stt_link.stt)
    stt.pause_prediction = score
    handler._prepare_near_pause(stt)  # pyright: ignore[reportPrivateUsage]
    assert bool(asked) is prepares
