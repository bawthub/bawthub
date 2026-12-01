"""Deterministic Whisper adapter checks; real recognition is a live receipt."""

from pathlib import Path

import msgpack
import numpy as np
import pytest
from fastapi.testclient import TestClient
from starlette.testclient import WebSocketTestSession

from whisper_stt_service.app import create_app
from whisper_stt_service.runtime import (
    MAX_PROMPT_CHARS,
    Segment,
    SpeechSession,
    WhisperRuntime,
)

FRAME = 1920  # 80 ms at 24 kHz


def energy_vad(window: np.ndarray) -> float:
    return 1.0 if float(np.abs(window).mean()) > 0.05 else 0.0


class Transcriber:
    def __init__(self, text: str = "hello there"):
        self.text = text
        self.calls: list[tuple[float, str | None]] = []

    def __call__(self, audio: np.ndarray, prompt: str | None) -> list[Segment]:
        self.calls.append((audio.size / 16000, prompt))
        return [Segment(0.0, self.text)]


def audio(session: SpeechSession, seconds: float, level: float) -> list[dict]:
    messages = []
    for _ in range(round(seconds / 0.08)):
        messages += session.process({"type": "Audio", "pcm": [level] * FRAME})
    return messages


def words(messages: list[dict]) -> list[str]:
    return [m["text"] for m in messages if m["type"] == "Word"]


def test_utterance_is_transcribed_once_when_speech_ends():
    transcribe = Transcriber()
    session = SpeechSession(transcribe, energy_vad)
    assert words(audio(session, 0.4, 0.0)) == []
    speaking = audio(session, 1.0, 0.3)
    # No speculative words while the user is talking, and the pause signal
    # says "speaking" so the backend does not end the turn.
    assert words(speaking) == []
    assert [m["prs"][2] for m in speaking if m["type"] == "Step"][-1] == 0.0
    tail = audio(session, 0.6, 0.0)
    assert words(tail) == [" hello", " there"]
    assert len(transcribe.calls) == 1
    # Utterance includes pre-roll and its trailing silence, not the whole stream.
    assert 1.0 < transcribe.calls[0][0] < 1.9
    first_word = next(m for m in tail if m["type"] == "Word")
    # Timestamp is stream time: the utterance began ~0.4 s minus pre-roll.
    assert 0.0 <= first_word["start_time"] <= 0.4
    # Words precede the pause Step in the same batch, as with Vosk.
    word_at = tail.index(first_word)
    later_steps = [m for m in tail[word_at:] if m["type"] == "Step"]
    assert later_steps and later_steps[-1]["prs"][2] == 1.0


def test_marker_finalizes_open_speech_before_echo():
    transcribe = Transcriber("tail")
    session = SpeechSession(transcribe, energy_vad)
    audio(session, 0.5, 0.3)
    session.process({"type": "Audio", "pcm": [0.3] * 500})
    messages = session.process({"type": "Marker", "id": 7})
    assert [m["type"] for m in messages if m["type"] != "Step"] == ["Word", "Marker"]
    assert messages[-1] == {"type": "Marker", "id": 7}
    # A second marker with nothing open produces only the echo.
    assert session.process({"type": "Marker", "id": 8}) == [{"type": "Marker", "id": 8}]


def test_short_noise_blip_is_not_transcribed():
    transcribe = Transcriber()
    session = SpeechSession(transcribe, energy_vad)
    audio(session, 0.08, 0.3)
    audio(session, 0.8, 0.0)
    assert transcribe.calls == []


def test_long_monologue_is_cut_before_whispers_window():
    transcribe = Transcriber()
    session = SpeechSession(transcribe, energy_vad)
    messages = audio(session, 29.0, 0.3)
    assert len(transcribe.calls) == 1
    assert transcribe.calls[0][0] <= 28.1
    assert words(messages)


def test_prompt_reaches_whisper_normalized_and_bounded():
    transcribe = Transcriber()
    session = SpeechSession(transcribe, energy_vad)
    assert (
        session.process({"type": "Prompt", "text": "Try  the\nKestrel  route."}) == []
    )
    audio(session, 0.5, 0.3)
    session.process({"type": "Marker", "id": 1})
    assert transcribe.calls[-1][1] == "Try the Kestrel route."
    session.process({"type": "Prompt", "text": "x" * 5000})
    assert session.prompt is not None and len(session.prompt) == MAX_PROMPT_CHARS
    session.process({"type": "Prompt", "text": "   "})
    assert session.prompt is None


@pytest.mark.parametrize(
    "message",
    [
        {"type": "Audio", "pcm": []},
        {"type": "Audio", "pcm": [0.0] * 24001},
        {"type": "Audio", "pcm": [float("nan")]},
        {"type": "Marker", "id": "1"},
        {"type": "Prompt", "text": 3},
        {"type": "Other"},
    ],
)
def test_invalid_messages_rejected(message: dict):
    with pytest.raises(ValueError):
        SpeechSession(Transcriber(), energy_vad).process(message)


class FakeRuntime(WhisperRuntime):
    def __init__(self, fail: bool = False):
        super().__init__(Path("/nonexistent"), device="cuda")
        self.fail = fail

    def start(self) -> None:
        if self.fail:
            raise RuntimeError("no GPU")
        self.model = object()
        self.vad_session = object()

    def session(self) -> SpeechSession:
        return SpeechSession(Transcriber("ok"), energy_vad)


def recv(ws: WebSocketTestSession) -> dict:
    return msgpack.unpackb(ws.receive_bytes(), raw=False)


def send(ws: WebSocketTestSession, message: dict) -> None:
    ws.send_bytes(msgpack.packb(message, use_bin_type=True))


@pytest.mark.parametrize("fail", [False, True])
def test_health_reflects_model_readiness(fail: bool):
    with TestClient(create_app(FakeRuntime(fail), max_sessions=2)) as client:
        response = client.get("/api/build_info")
        assert response.status_code == (503 if fail else 200)
        body = response.json()
        assert body["provider"] == "whisper"
        assert body["model_ready"] is not fail


def test_websocket_protocol_and_session_limit():
    with TestClient(create_app(FakeRuntime(), max_sessions=1)) as client:
        with client.websocket_connect("/api/asr-streaming") as ws:
            assert recv(ws) == {"type": "Ready"}
            with client.websocket_connect("/api/asr-streaming") as busy:
                assert recv(busy)["type"] == "Error"
            send(ws, {"type": "Prompt", "text": "hi"})
            send(ws, {"type": "Audio", "pcm": [0.3] * FRAME * 6})
            send(ws, {"type": "Marker", "id": 3})
            seen = []
            while not seen or seen[-1]["type"] != "Marker":
                seen.append(recv(ws))
            assert [m["text"] for m in seen if m["type"] == "Word"] == [" ok"]
        # The slot is released when the client leaves.
        with client.websocket_connect("/api/asr-streaming") as again:
            assert recv(again) == {"type": "Ready"}
        assert client.get("/health").json()["sessions"] == 0
