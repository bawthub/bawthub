"""Deterministic Whisper adapter checks; real recognition is a live receipt."""

from pathlib import Path
from types import SimpleNamespace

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


def test_health_fails_once_the_graphics_card_is_gone():
    """TASK-4894: the model stays loaded, so only the driver knows."""
    with TestClient(create_app(FakeRuntime(), card_lost=lambda: True)) as client:
        response = client.get("/health")
        assert response.status_code == 503
        assert response.json()["error"] == "The graphics card is gone"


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


class WordRuntime(FakeRuntime):
    def __init__(self):
        super().__init__()
        self.calls: list[tuple[int, str | None]] = []

    def transcribe_words(self, audio: np.ndarray, prompt: str | None) -> list[dict]:
        self.calls.append((audio.size, prompt))
        return [{"text": "Fable", "start": 0.1, "end": 0.5}]


def test_one_shot_transcribe_resamples_and_passes_prompt():
    runtime = WordRuntime()
    with TestClient(create_app(runtime)) as client:
        clip = np.full(24000, 0.1, dtype="<f4").tobytes()
        body = msgpack.packb({"audio": clip, "prompt": "  Glossary:\n Fable. "})
        response = client.post("/api/transcribe", content=body)
        assert response.status_code == 200
        assert response.json() == {
            "words": [{"text": "Fable", "start": 0.1, "end": 0.5}]
        }
        size, prompt = runtime.calls[0]
        assert abs(size - 16000) <= 2  # one second at Whisper's 16 kHz
        assert prompt == "Glossary: Fable."


@pytest.mark.parametrize(
    "body",
    [
        b"not msgpack",
        msgpack.packb({"prompt": "x"}),
        msgpack.packb({"audio": b"", "prompt": ""}),
        msgpack.packb({"audio": np.array([np.nan], "<f4").tobytes()}),
        msgpack.packb({"audio": b"\0\0\0\0", "prompt": 5}),
    ],
)
def test_one_shot_transcribe_rejects_bad_bodies(body: bytes):
    runtime = WordRuntime()
    with TestClient(create_app(runtime)) as client:
        assert client.post("/api/transcribe", content=body).status_code == 400
    assert runtime.calls == []


def test_one_shot_transcribe_unavailable_without_model():
    with TestClient(create_app(FakeRuntime(fail=True))) as client:
        clip = np.zeros(2400, "<f4").tobytes()
        response = client.post(
            "/api/transcribe", content=msgpack.packb({"audio": clip})
        )
        assert response.status_code == 503


def test_load_waits_for_free_gpu_memory(monkeypatch: pytest.MonkeyPatch):
    import asyncio

    from whisper_stt_service.app import wait_for_gpu_memory

    readings = iter([1000, 2000, 5000])
    calls: list[int] = []

    def free() -> int | None:
        value = next(readings)
        calls.append(value)
        return value

    monkeypatch.setenv("WHISPER_MIN_FREE_GPU_MIB", "3000")
    asyncio.run(wait_for_gpu_memory("cuda", free, retry_sec=0))
    assert calls == [1000, 2000, 5000]
    # No reading, CPU, or no threshold: load at once.
    asyncio.run(wait_for_gpu_memory("cuda", lambda: None, retry_sec=0))
    asyncio.run(wait_for_gpu_memory("cpu", lambda: 0, retry_sec=0))
    monkeypatch.delenv("WHISPER_MIN_FREE_GPU_MIB")
    asyncio.run(wait_for_gpu_memory("cuda", lambda: 0, retry_sec=0))


@pytest.mark.parametrize("wait_sec, second", [(0.05, 503), (5.0, 200)])
def test_a_second_clip_waits_briefly_for_the_first(wait_sec: float, second: int):
    """TASK-5085: two calls at once both get their re-read; a stuck one is refused."""
    import threading

    entered, release = threading.Event(), threading.Event()

    class SlowRuntime(WordRuntime):
        def transcribe_words(self, audio: np.ndarray, prompt: str | None) -> list[dict]:
            entered.set()
            release.wait(5)
            return super().transcribe_words(audio, prompt)

    runtime = SlowRuntime()
    body = msgpack.packb({"audio": np.zeros(2400, "<f4").tobytes()})
    with TestClient(create_app(runtime, busy_wait_sec=wait_sec)) as client:
        first: list[int] = []
        worker = threading.Thread(
            target=lambda: first.append(
                client.post("/api/transcribe", content=body).status_code
            )
        )
        worker.start()
        assert entered.wait(5)
        if second == 200:
            threading.Timer(0.1, release.set).start()
        assert client.post("/api/transcribe", content=body).status_code == second
        release.set()
        worker.join(5)
        assert first == [200]
        # Free again once the first clip is done.
        assert client.post("/api/transcribe", content=body).status_code == 200


def test_one_shot_transcribe_refuses_an_oversized_body():
    from whisper_stt_service.runtime import MAX_FINAL_SAMPLES

    runtime = WordRuntime()
    big = msgpack.packb({"audio": b"\0" * (MAX_FINAL_SAMPLES * 4 + 128 * 1024)})
    with TestClient(create_app(runtime)) as client:
        assert client.post("/api/transcribe", content=big).status_code == 413

        def chunks():
            yield big

        # No declared length: the streamed read still stops at the limit.
        streamed = client.post("/api/transcribe", content=chunks())
        assert streamed.status_code == 413
    assert runtime.calls == []


def test_an_unclear_reread_is_not_retried_and_leaves_the_live_words():
    """TASK-5007: retries on an unclear short clip outlasted the call's 2 s."""
    asked: dict[str, object] = {}

    def segment(*words: tuple[str, float]) -> SimpleNamespace:
        return SimpleNamespace(
            words=[
                SimpleNamespace(word=w, start=0.0, end=0.2, probability=p)
                for w, p in words
            ]
        )

    class Whisper:
        def transcribe(self, audio: np.ndarray, **options: object):
            asked.update(options)
            said = segment((" a", 0.98), (" lighthouse.", 0.45))
            unsure = segment((" have", 0.17), (" a", 0.45))
            return iter((said, unsure, segment())), None

    runtime = WhisperRuntime(Path("/nonexistent"))
    runtime.model = Whisper()
    heard = runtime.transcribe_words(np.zeros(16000 * 5, np.float32), None)
    assert [w["text"] for w in heard] == ["a", "lighthouse."]
    assert asked["temperature"] == 0.0
    assert asked["max_new_tokens"] == 50
