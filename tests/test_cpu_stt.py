"""Deterministic protocol checks; real recognition is a separate live receipt."""

import asyncio
import json
import threading
import time
from pathlib import Path
from types import SimpleNamespace

import msgpack
import numpy as np
import pytest
from fastapi.testclient import TestClient
from starlette.testclient import WebSocketTestSession
from starlette.websockets import WebSocketDisconnect

from cpu_stt_service import final_pass
from cpu_stt_service.app import create_app, run_cpu
from cpu_stt_service.final_pass import FinalReader
from cpu_stt_service.runtime import CpuRuntime, SpeechSession


class Recognizer:
    def __init__(self):
        self.audio: list[bytes] = []
        self.finalized = False
        self.endpoint = False

    def AcceptWaveform(self, data: bytes) -> bool:
        self.audio.append(data)
        return self.endpoint

    def Result(self) -> str:
        return json.dumps({"result": [{"word": "hello", "start": 0.0}]})

    def PartialResult(self) -> str:
        return '{"partial":"revisable words"}'

    def FinalResult(self) -> str:
        self.finalized = True
        return json.dumps({"result": [{"word": "tail", "start": 0.0}]})


def test_frame_clock_resampling_and_no_speculative_words():
    decoder = Recognizer()
    session = SpeechSession(lambda: decoder)
    assert session.process({"type": "Audio", "pcm": [0.1] * 1000}) == []
    messages = session.process({"type": "Audio", "pcm": [0.1] * 2840})
    assert len(decoder.audio) == 2
    assert abs(sum(map(len, decoder.audio)) - 5120) <= 2
    steps = [m for m in messages if m["type"] == "Step"]
    assert [m["step_idx"] for m in steps] == [1, 2]
    assert all(m["prs"][2] == 0.0 for m in steps)
    # TASK-3527: the live guess is sent once per change, never as a Word.
    assert [m for m in messages if m["type"] == "Partial"] == [
        {"type": "Partial", "text": "revisable words"}
    ]
    assert not any(m["type"] == "Word" for m in messages)


def test_partial_cleared_when_utterance_finalizes():
    decoder = Recognizer()
    session = SpeechSession(lambda: decoder)
    session.process({"type": "Audio", "pcm": [0.0] * 1920})
    decoder.endpoint = True
    messages = session.process({"type": "Audio", "pcm": [0.0] * 1920})
    assert messages[0] == {"type": "Word", "text": " hello", "start_time": 0.0}
    assert {"type": "Partial", "text": ""} in messages


def test_final_words_and_pause_signal():
    decoder = Recognizer()
    decoder.endpoint = True
    session = SpeechSession(lambda: decoder)
    messages = session.process({"type": "Audio", "pcm": [0.0] * 1920})
    assert messages[0] == {"type": "Word", "text": " hello", "start_time": 0.0}
    assert messages[1]["type"] == "Step"
    assert messages[1]["prs"][2] == 1.0


@pytest.mark.parametrize(
    ("words", "expected"),
    [
        ([{"word": "huh", "start": 0.0, "conf": 0.6}], []),
        ([{"word": "but", "start": 0.0, "conf": 0.77}], []),
        ([{"word": "okay", "start": 0.0, "conf": 0.83}], [" okay"]),
        ([{"word": "yes", "start": 0.0}], [" yes"]),
        (
            [
                {"word": "try", "start": 0.0, "conf": 1.0},
                {"word": "it", "start": 0.3, "conf": 0.5},
            ],
            [" try", " it"],
        ),
    ],
)
def test_lone_low_confidence_noise_word_is_dropped(
    words: list[dict], expected: list[str]
):
    """TASK-3016: room noise becomes one low-confidence word; real speech passes."""

    class Lone(Recognizer):
        def Result(self) -> str:
            return json.dumps({"result": words})

    decoder = Lone()
    decoder.endpoint = True
    session = SpeechSession(lambda: decoder)
    messages = session.process({"type": "Audio", "pcm": [0.0] * 1920})
    assert [m["text"] for m in messages if m["type"] == "Word"] == expected


def test_marker_drains_partial_frame_before_echo_and_preserves_absolute_time():
    decoders: list[Recognizer] = []

    def factory():
        decoder = Recognizer()
        decoders.append(decoder)
        return decoder

    session = SpeechSession(factory)
    session.process({"type": "Audio", "pcm": [0.1] * 1200})
    responses = session.process({"type": "Marker", "id": 7})
    assert decoders[0].audio and decoders[0].finalized
    assert responses[-2:] == [
        {"type": "Word", "text": " tail", "start_time": 0.0},
        {"type": "Marker", "id": 7},
    ]
    session.process({"type": "Audio", "pcm": [0.1] * 1920})
    responses = session.process({"type": "Marker", "id": 8})
    assert responses[-2]["start_time"] == pytest.approx(0.05)
    assert session.pending.size == 0


def test_repeated_short_flushes_do_not_advance_clock_beyond_input():
    session = SpeechSession(Recognizer)
    messages = []
    for marker in range(20):
        messages.extend(session.process({"type": "Audio", "pcm": [0.0] * 100}))
        messages.extend(session.process({"type": "Marker", "id": marker}))
    assert [m["step_idx"] for m in messages if m["type"] == "Step"] == [1]


@pytest.mark.parametrize(
    "message",
    [
        {"type": "Audio", "pcm": []},
        {"type": "Audio", "pcm": [0.0] * 24001},
        {"type": "Audio", "pcm": [[0.0]]},
        {"type": "Audio", "pcm": [float("nan")]},
        {"type": "Audio", "pcm": [float("inf")]},
        {"type": "Marker", "id": True},
        {"type": "Unknown"},
    ],
)
def test_invalid_audio_and_markers_rejected(message: dict):
    with pytest.raises(ValueError):
        SpeechSession(Recognizer).process(message)


class Runtime(CpuRuntime):
    def __init__(self, *, fail: bool = False):
        super().__init__(Path("/unused-fixture-model"))
        self.fail = fail

    def start(self):
        if self.fail:
            raise RuntimeError("model missing")
        self.model = object()

    def session(self):
        return SpeechSession(Recognizer)


@pytest.mark.parametrize("fail", [False, True])
def test_health_is_model_ready_not_just_process_alive(fail: bool):
    with TestClient(create_app(Runtime(fail=fail))) as client:
        for path in ("/health", "/api/build_info"):
            response = client.get(path)
            assert response.status_code == (503 if fail else 200)
            assert response.json()["model_ready"] is not fail
            assert response.json()["device"] == "cpu"


def send(socket: WebSocketTestSession, message: dict):
    socket.send_bytes(msgpack.packb(message))


def receive(socket: WebSocketTestSession) -> dict:
    return msgpack.unpackb(socket.receive_bytes())


def test_websocket_protocol_capacity_tail_and_slot_release():
    with TestClient(create_app(Runtime())) as client:
        with client.websocket_connect("/api/asr-streaming") as socket:
            assert receive(socket) == {"type": "Ready"}
            with client.websocket_connect("/api/asr-streaming") as busy:
                assert receive(busy)["type"] == "Error"
                with pytest.raises(WebSocketDisconnect):
                    receive(busy)
            send(socket, {"type": "Audio", "pcm": [0.1] * 100})
            send(socket, {"type": "Marker", "id": 1})
            assert receive(socket) == {"type": "Partial", "text": "revisable words"}
            assert receive(socket) == {"type": "Partial", "text": ""}
            assert receive(socket)["text"] == " tail"
            assert receive(socket) == {"type": "Marker", "id": 1}
        with client.websocket_connect("/api/asr-streaming") as socket:
            assert receive(socket) == {"type": "Ready"}


def test_unready_and_malformed_streams_fail_explicitly():
    with TestClient(create_app(Runtime(fail=True))) as client:
        with client.websocket_connect("/api/asr-streaming") as socket:
            assert receive(socket)["type"] == "Error"
    with TestClient(create_app(Runtime())) as client:
        with client.websocket_connect("/api/asr-streaming") as socket:
            assert receive(socket)["type"] == "Ready"
            socket.send_bytes(b"invalid msgpack")
            assert receive(socket)["type"] == "Error"
            with pytest.raises(WebSocketDisconnect):
                receive(socket)


@pytest.mark.asyncio
async def test_cancellation_waits_for_native_work_before_releasing_slot():
    started, finish = threading.Event(), threading.Event()

    def work():
        started.set()
        finish.wait()

    task = asyncio.create_task(run_cpu(work))
    await asyncio.to_thread(started.wait)
    task.cancel()
    await asyncio.sleep(0)
    assert not task.done()
    finish.set()
    with pytest.raises(asyncio.CancelledError):
        await task


class Reader(FinalReader):
    """TASK-3527: stands in for faster-whisper."""

    def __init__(self, ready: bool = True):
        super().__init__(Path("/nonexistent"))
        self.model = object() if ready else None
        self.calls: list[tuple[int, str | None]] = []

    def transcribe_words(self, audio: np.ndarray, prompt: str | None) -> list[dict]:
        self.calls.append((audio.size, prompt))
        return [{"text": "Fable", "start": 0.1, "end": 0.4}]


def _clip(seconds: float = 1.0, prompt: str = "Fable  Caid") -> bytes:
    audio = np.zeros(int(24000 * seconds), dtype="<f4").tobytes()
    return msgpack.packb({"audio": audio, "prompt": prompt}, use_bin_type=True)


def test_transcribe_rereads_finished_clip_at_16k_with_prompt():
    reader = Reader()
    with TestClient(create_app(Runtime(), reader)) as client:
        res = client.post("/api/transcribe", content=_clip())
        assert res.status_code == 200
        assert res.json() == {"words": [{"text": "Fable", "start": 0.1, "end": 0.4}]}
        assert reader.calls == [(16000, "Fable Caid")]
        assert client.get("/health").json()["final_pass_ready"] is True


def test_transcribe_unavailable_or_malformed_keeps_live_words():
    with TestClient(create_app(Runtime(), Reader(ready=False))) as client:
        assert client.post("/api/transcribe", content=_clip()).status_code == 503
        assert client.get("/health").status_code == 200, "Vosk alone stays healthy"
    with TestClient(create_app(Runtime())) as client:
        assert client.post("/api/transcribe", content=_clip()).status_code == 503
    with TestClient(create_app(Runtime(), Reader())) as client:
        assert client.post("/api/transcribe", content=b"nope").status_code == 400
        assert client.post("/api/transcribe", content=_clip(31)).status_code == 413


@pytest.mark.parametrize("wait_sec, second", [(0.05, 503), (5.0, 200)])
def test_a_second_clip_waits_briefly_for_the_first(wait_sec: float, second: int):
    """TASK-5085: same as the GPU service."""
    entered, release = threading.Event(), threading.Event()

    class SlowReader(Reader):
        def transcribe_words(self, audio: np.ndarray, prompt: str | None) -> list[dict]:
            entered.set()
            release.wait(5)
            return super().transcribe_words(audio, prompt)

    app = create_app(Runtime(), SlowReader(), busy_wait_sec=wait_sec)
    with TestClient(app) as client:
        first: list[int] = []
        worker = threading.Thread(
            target=lambda: first.append(
                client.post("/api/transcribe", content=_clip()).status_code
            )
        )
        worker.start()
        assert entered.wait(5)
        if second == 200:
            threading.Timer(0.1, release.set).start()
        assert client.post("/api/transcribe", content=_clip()).status_code == second
        release.set()
        worker.join(5)
        assert first == [200]
        # Free again once the first clip is done.
        assert client.post("/api/transcribe", content=_clip()).status_code == 200


@pytest.mark.parametrize(
    ("window_sec", "broken", "expected"),
    [
        (0.30, None, "faster-whisper-small.en"),
        (0.49, None, "faster-whisper-base.en"),
        (0.30, "faster-whisper-small.en", "faster-whisper-base.en"),
        (0.30, "faster-whisper-base.en", None),
    ],
)
def test_a_slow_cpu_keeps_the_quick_reread_model(
    monkeypatch: pytest.MonkeyPatch,
    window_sec: float,
    broken: str | None,
    expected: str | None,
):
    """TASK-4502: small.en takes about 4 s on a slow CPU, when the call gives up."""
    loads: list[str] = []

    def load(self: FinalReader, model: final_pass.FinalModel) -> None:
        loads.append(model.name)
        if model.name == broken:
            raise final_pass.FinalModelError("no download")
        self.model, self.model_name = object(), model.name

    monkeypatch.setattr(FinalReader, "load", load)
    monkeypatch.setattr(FinalReader, "window_sec", lambda self: window_sec)
    monkeypatch.setattr("cpu_stt_service.app.ensure_model", lambda path: path)
    monkeypatch.setattr("cpu_stt_service.app.CpuRuntime", lambda path: Runtime())
    with TestClient(create_app()) as client:
        wanted = ["faster-whisper-base.en"]
        if window_sec <= 0.35 and broken != "faster-whisper-base.en":
            wanted.append("faster-whisper-small.en")
        deadline = time.monotonic() + 5
        while (
            loads != wanted
            or client.get("/health").json()["final_pass_model"] != expected
        ):
            assert time.monotonic() < deadline, loads
            time.sleep(0.01)
        assert client.get("/health").json()["final_pass_ready"] is bool(expected)
    assert loads == wanted


def test_a_reread_that_loops_is_cut_short():
    """TASK-4502: Whisper's retries turned a 0.8 s re-read into 24 s."""
    asked: dict[str, object] = {}

    class Whisper:
        def transcribe(self, audio: np.ndarray, **options: object):
            asked.update(options)
            return iter(()), None

    reader = FinalReader(Path("/nonexistent"))
    reader.model = Whisper()
    assert reader.transcribe_words(np.zeros(16000 * 5, np.float32), None) == []
    assert asked["temperature"] == 0.0
    assert asked["max_new_tokens"] == 50


def test_words_whisper_is_unsure_of_are_left_to_the_live_ones():
    """TASK-4502: it wrote "have a second" over the silence after a sentence."""

    def segment(*words: tuple[str, float]) -> SimpleNamespace:
        return SimpleNamespace(
            words=[
                SimpleNamespace(word=w, start=0.0, end=0.2, probability=p)
                for w, p in words
            ]
        )

    class Whisper:
        def transcribe(self, audio: np.ndarray, **options: object):
            said = segment((" a", 0.98), (" lighthouse.", 0.45))
            made_up = segment((" have", 0.17), (" a", 0.45), (" second.", 0.17))
            return iter((said, made_up, segment())), None

    reader = FinalReader(Path("/nonexistent"))
    reader.model = Whisper()
    words = reader.transcribe_words(np.zeros(16000, np.float32), None)
    assert [w["text"] for w in words] == ["a", "lighthouse."]
