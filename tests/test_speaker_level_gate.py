"""TASK-2744: quiet background speech is ignored relative to the caller's voice."""

from dataclasses import dataclass

import numpy as np
import pytest

from bawthub.handler import BawtHubHandler
from bawthub.speaker_level_gate import SpeakerLevelGate, margin_from_env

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
