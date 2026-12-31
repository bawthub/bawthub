"""TASK-2744: quiet background speech is ignored relative to the caller's voice."""

from dataclasses import dataclass

import numpy as np
import pytest

from bawthub.handler import BawtHubHandler
from bawthub.speaker_level_gate import (
    SpeakerLevelGate,
    frame_level_db,
    margin_from_env,
)

SR = 24000
FRAME = 480  # 20 ms


def _speech_like(seconds: float, amplitude: float, seed: int) -> np.ndarray:
    """Syllable-modulated noise: a stand-in for a speech clip."""
    rng = np.random.default_rng(seed)
    n = int(seconds * SR)
    t = np.arange(n) / SR
    envelope = 0.5 * (1 + np.sin(2 * np.pi * 4 * t))
    return (amplitude * envelope * rng.standard_normal(n)).astype(np.float32)


def _mixed_call() -> np.ndarray:
    """Voice for 0-2 s, a -20 dB 'TV' speaking alone 3-6 s, voice again 7-8 s."""
    audio = np.zeros(int(9 * SR), dtype=np.float32)
    voice = 0.2
    tv = voice * 10 ** (-20 / 20)
    audio[: 2 * SR] += _speech_like(2, voice, 1)
    audio[3 * SR : 6 * SR] += _speech_like(3, tv, 2)
    audio[7 * SR : 8 * SR] += _speech_like(1, voice, 3)
    audio += _speech_like(9, tv, 4) * 0.2  # room tone
    return audio


def _replay(gate: SpeakerLevelGate, audio: np.ndarray) -> None:
    for i in range(0, len(audio), FRAME):
        gate.add_frame((i + FRAME) / SR, audio[i : i + FRAME])


VOICE_WORDS = [(0.3, "hello"), (1.0, "there"), (7.2, "again")]
TV_WORDS = [(3.5, "breaking"), (4.5, "news"), (5.4, "tonight")]


def test_replay_keeps_voice_and_drops_quiet_speech() -> None:
    gate = SpeakerLevelGate(margin_db=15)
    _replay(gate, _mixed_call())
    kept = [w for t, w in sorted(VOICE_WORDS + TV_WORDS) if gate.accept_word(t)]
    assert kept == ["hello", "there", "again"]
    assert not gate.allows_barge_in(5.0)
    assert gate.allows_barge_in(7.5)


def test_margin_zero_turns_the_gate_off() -> None:
    gate = SpeakerLevelGate(margin_db=0)
    _replay(gate, _mixed_call())
    assert all(gate.accept_word(t) for t, _ in sorted(VOICE_WORDS + TV_WORDS))


def test_margin_setting(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.delenv("VOICE_SPEAKER_GATE_DB", raising=False)
    assert margin_from_env() == 15
    monkeypatch.setenv("VOICE_SPEAKER_GATE_DB", "0")
    assert margin_from_env() == 0
    monkeypatch.setenv("VOICE_SPEAKER_GATE_DB", "10")
    assert margin_from_env() == 10


@dataclass
class Word:
    text: str
    start_time: float


class FakeSTT:
    def __init__(self, words: list[Word]) -> None:
        self.words = words
        self.pause_prediction = type("P", (), {"value": 1.0})()

    def __aiter__(self):
        async def gen():
            for w in self.words:
                yield w

        return gen()


@pytest.mark.asyncio
async def test_handler_ignores_quiet_words_without_interrupting(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    handler = BawtHubHandler()
    handler.speaker_gate = SpeakerLevelGate(margin_db=15)
    _replay(handler.speaker_gate, _mixed_call())
    handler.speaker_gate.accept_word(0.3)  # caller established
    interrupts: list[str] = []
    deltas: list[str] = []

    async def interrupt_bot() -> None:
        interrupts.append("x")

    async def add_delta(text: str, _role: str) -> bool:
        deltas.append(text)
        return len(deltas) == 1

    monkeypatch.setattr(handler, "interrupt_bot", interrupt_bot)
    monkeypatch.setattr(handler, "add_chat_message_delta", add_delta)
    monkeypatch.setattr(handler.chatbot, "conversation_state", lambda: "bot_speaking")

    stt = FakeSTT([Word(w, t) for t, w in TV_WORDS])
    await handler.stt_loop(stt)  # type: ignore[arg-type]
    assert deltas == [] and interrupts == []
    assert handler.user_turn_word_count == 0

    await handler.stt_loop(FakeSTT([Word("again", 7.2)]))  # type: ignore[arg-type]
    assert deltas == ["again"] and interrupts == ["x"]


class _Live:
    """Feeds audio up to each word's window, as a live call would."""

    def __init__(self, gate: SpeakerLevelGate, audio: np.ndarray) -> None:
        self.gate, self.audio, self.pos = gate, audio, 0

    def word(self, t: float) -> bool:
        end = int((t + 0.7) * SR)
        while self.pos + FRAME <= min(end, len(self.audio)):
            frame = self.audio[self.pos : self.pos + FRAME]
            self.gate.add_frame((self.pos + FRAME) / SR, frame)
            self.pos += FRAME
        return self.gate.accept_word(t)


def test_one_loud_word_cannot_lock_the_caller_out() -> None:
    """TASK-2786: a +25 dB spike, then normal speech, is heard straight away."""
    gate = SpeakerLevelGate(margin_db=15)
    voice = 0.1
    audio = np.zeros(int(8 * SR), dtype=np.float32)
    audio[: 1 * SR] += _speech_like(1, voice, 1)
    audio[int(1.5 * SR) : int(1.9 * SR)] += _speech_like(
        0.4, voice * 10 ** (25 / 20), 2
    )
    audio[2 * SR : 8 * SR] += _speech_like(6, voice, 3)
    live = _Live(gate, audio)
    assert live.word(0.2) and live.word(0.5)
    assert live.word(1.6)  # the loud moment is the caller too
    assert all(live.word(t) for t in (2.2, 2.8, 3.4, 4.0, 5.0, 6.0))
    assert gate.allows_barge_in(6.5)


def test_quieter_caller_recovers_but_tv_stays_rejected() -> None:
    """The reference sinks a few dB when nothing is accepted, never to TV level."""
    gate = SpeakerLevelGate(margin_db=15)
    loud, quieter, tv = 0.2, 0.2 * 10 ** (-17 / 20), 0.2 * 10 ** (-22 / 20)
    audio = np.zeros(int(20 * SR), dtype=np.float32)
    audio[: 2 * SR] += _speech_like(2, loud, 1)
    audio[3 * SR : 12 * SR] += _speech_like(9, tv, 2)
    audio[13 * SR : 20 * SR] += _speech_like(7, quieter, 3)
    live = _Live(gate, audio)
    assert live.word(0.3) and live.word(1.0)
    assert not any(live.word(t) for t in (3.5, 5.0, 7.0, 9.0, 11.0))
    assert all(live.word(t) for t in (15.0, 16.0, 17.0, 18.0, 19.0))


def test_word_with_no_recorded_input_is_let_in() -> None:
    """TASK-2826: a word time we hold no audio for is not judged silent."""
    gate = SpeakerLevelGate(margin_db=15.0)
    loud = np.full(1920, 0.2, dtype=np.float32)
    for i in range(1, 30):
        gate.add_frame(i * 0.08, loud)
    assert gate.accept_word(1.0)
    assert gate.accept_word(30.0)
    # Only the word with real audio set the caller's reference.
    assert gate.reference_db == pytest.approx(frame_level_db(loud))


@pytest.mark.parametrize("margin_db", [15, 0])
def test_a_word_made_up_from_silence_is_dropped(margin_db: float) -> None:
    """TASK-4832: a silent mic's first word, "Thanks.", was sent as the caller's."""
    gate = SpeakerLevelGate(margin_db=margin_db)
    live = _Live(gate, np.zeros(6 * SR, dtype=np.float32))
    assert not live.word(3.0)
    assert gate.reference_db is None


@pytest.mark.parametrize("late", [0.3, 1.0, 1.5])
def test_a_quiet_first_word_is_kept_when_the_mic_mutes_after_it(late: float) -> None:
    """TASK-4832: noise suppression can leave digital silence around soft speech."""
    audio = np.zeros(6 * SR, dtype=np.float32)
    audio[2 * SR : int(2.4 * SR)] = _speech_like(0.4, 10 ** (-60 / 20), 1)
    live = _Live(SpeakerLevelGate(margin_db=15), audio)
    assert live.word(2.4 + late)


def test_sentence_final_word_reported_late_is_kept() -> None:
    """TASK-2865: the STT times a word up to ~0.35 s after its sound starts.

    Modeled on a live probe of "Did your house crash?": the last word starts
    loud, fades and is followed by silence, and the STT reports it 0.3 s after
    its onset. Judging only from 0.1 s before that time saw the fading tail and
    dropped the word as background speech.
    """
    gate = SpeakerLevelGate(margin_db=15)
    voice = 0.3
    audio = np.zeros(int(4 * SR), dtype=np.float32)
    audio[int(0.2 * SR) : int(1.6 * SR)] = _speech_like(1.4, voice, 1)
    onset = int(1.6 * SR)
    audio[onset : onset + int(0.2 * SR)] = _speech_like(0.2, voice, 2)
    tail = voice * 10 ** (-22 / 20)
    audio[onset + int(0.2 * SR) : onset + int(0.45 * SR)] = _speech_like(0.25, tail, 3)
    live = _Live(gate, audio)
    # Earlier words, each reported ~0.3 s after it starts.
    assert all(live.word(t) for t in (0.5, 0.8, 1.2))
    assert live.word(1.6 + 0.3), "the sentence's last word was dropped"


def _sentence_then(after: np.ndarray, *, fade_db: float = 0.0) -> np.ndarray:
    """A caller speaking for 2 s over a -65 dB room, then ``after``.

    The last 0.7 s of the sentence is ``fade_db`` quieter than the rest.
    """
    voice = 0.14
    said = _speech_like(2, voice, 1)
    said[int(1.3 * SR) :] *= 10 ** (fade_db / 20)
    audio = np.concatenate([said, after]).astype(np.float32)
    return audio + _speech_like(len(audio) / SR, 10 ** (-65 / 20), 9)


QUIET_ROOM = np.zeros(2 * SR, dtype=np.float32)


@pytest.mark.parametrize("late", [0.45, 0.65, 1.0])
def test_last_word_reported_in_the_silence_after_it_is_kept(late: float) -> None:
    """TASK-2865: "isn't it?" on the live recognizer: "it?" came 0.65 s after its
    sound ended, so the audio at its time was the empty room, -65 dB."""
    gate = SpeakerLevelGate(margin_db=15)
    live = _Live(gate, _sentence_then(QUIET_ROOM))
    assert all(live.word(t) for t in (0.4, 0.8, 1.2))
    assert live.word(2.0 + late)
    assert gate.word_level_db(2.0 + late) < -40, "the word's own time is silent"


def test_voice_trailing_off_at_the_end_of_a_sentence_is_kept() -> None:
    """TASK-2865: "this evening." ended 17 dB under the caller's own level."""
    gate = SpeakerLevelGate(margin_db=15)
    live = _Live(gate, _sentence_then(QUIET_ROOM, fade_db=-20))
    assert all(live.word(t) for t in (0.4, 0.8, 1.2))
    assert live.word(1.8)


def test_tv_after_the_caller_is_still_ignored() -> None:
    """Its own pauses don't make a TV's words the end of the caller's sentence."""
    tv = np.zeros(6 * SR, dtype=np.float32)
    for start, end in ((0.5, 2.0), (2.4, 4.0), (4.5, 5.2)):
        a, b = int(start * SR), int(end * SR)
        tv[a:b] = _speech_like((b - a) / SR, 0.014, 5)
    gate = SpeakerLevelGate(margin_db=15)
    live = _Live(gate, _sentence_then(tv))
    assert all(live.word(t) for t in (0.4, 0.8, 1.2))
    # Including each stretch's last word, reported in the silence after it.
    assert not any(live.word(2 + t) for t in (0.9, 1.5, 2.1, 3.0, 4.1, 5.0, 5.4))


@pytest.mark.asyncio
async def test_last_word_is_scored_on_its_sound_not_the_silence_after() -> None:
    """TASK-2865: the voice filter dropped last words at 0.34 against 0.35."""
    handler = BawtHubHandler()
    handler.speaker_gate = SpeakerLevelGate(margin_db=15)
    live = _Live(handler.speaker_gate, _sentence_then(QUIET_ROOM))
    assert all(live.word(t) for t in (0.4, 0.8, 1.2))
    live.word(2.5)
    ends: list[float | None] = []

    async def accept_word(_word_sec: float, sound_end: float | None = None) -> bool:
        ends.append(sound_end)
        return True

    handler.voice_filter.accept_word = accept_word  # type: ignore[method-assign]
    assert await handler.barge_in.heard_is_caller("word", 2.5)
    assert await handler.barge_in.heard_is_caller("word", 1.0)
    assert ends == [pytest.approx(2.0, abs=0.1), None]


@pytest.mark.asyncio
async def test_a_bystanders_word_is_dropped_without_logging_it(
    caplog: pytest.LogCaptureFixture,
) -> None:
    """TASK-4758: the transcript leaves their words out, so the log must too."""
    caplog.set_level("DEBUG")
    handler = BawtHubHandler()

    async def accept_word(_word_sec: float, sound_end: float | None = None) -> bool:
        return False

    handler.voice_filter.accept_word = accept_word  # type: ignore[method-assign]
    assert not await handler.barge_in.heard_is_caller("banana", 2.5)
    assert "Word dropped as another voice" in caplog.text
    assert "banana" not in caplog.text
