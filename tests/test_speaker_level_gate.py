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
    await handler._stt_loop(stt)  # type: ignore[arg-type]
    assert deltas == [] and interrupts == []
    assert handler.user_turn_word_count == 0

    await handler._stt_loop(FakeSTT([Word("again", 7.2)]))  # type: ignore[arg-type]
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
