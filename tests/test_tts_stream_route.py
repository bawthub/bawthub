"""ws /v1/tts/stream: Moshi-shaped stream for Home Assistant (TASK-1678 slice 4).

Fake utterances; no live synthesis.
"""

from collections.abc import AsyncIterator
from types import SimpleNamespace
from typing import Any

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from starlette.testclient import WebSocketTestSession
from starlette.websockets import WebSocketDisconnect

from bawthub.tts import stream_route
from bawthub.tts.base_provider import TTSAudioChunk
from bawthub.tts.utterance import VoiceUnavailableError


@pytest.fixture
def client() -> TestClient:
    app = FastAPI()
    app.include_router(stream_route.router)
    return TestClient(app)


def _collect(ws: WebSocketTestSession) -> tuple[bytes, int | None, str]:
    audio = b""
    while True:
        message = ws.receive()
        if message["type"] == "websocket.close":
            return audio, message.get("code"), message.get("reason", "")
        audio += message.get("bytes") or b""


def test_streams_ogg_for_the_whole_text_and_closes_normally(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
):
    calls: list[tuple[str, str, dict[str, Any]]] = []

    async def stream(
        voice: str, text: str, **kwargs: Any
    ) -> AsyncIterator[TTSAudioChunk]:
        calls.append((voice, text, kwargs))
        for _ in range(5):
            yield TTSAudioChunk(pcm=[0.1] * 1920, sample_rate=24000)

    monkeypatch.setattr(stream_route, "stream_utterance", stream)
    with client.websocket_connect("/v1/tts/stream?voice=nova-v&cfg_alpha=1.5") as ws:
        for word in "Hello there, kitchen.".split():
            ws.send_text(word)
        ws.send_bytes(b"\x00")
        audio, code, _ = _collect(ws)
    assert calls == [("nova-v", "Hello there, kitchen.", {"strict": True})]
    assert audio.startswith(b"OggS")
    assert code == 1000


def test_unavailable_voice_closes_with_error_not_another_voice(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
):
    async def stream(
        voice: str, text: str, **kwargs: Any
    ) -> AsyncIterator[TTSAudioChunk]:
        raise VoiceUnavailableError(voice, "no healthy provider owns this voice")
        yield

    monkeypatch.setattr(stream_route, "stream_utterance", stream)
    with client.websocket_connect("/v1/tts/stream?voice=gone") as ws:
        ws.send_text("hi")
        ws.send_bytes(b"\x00")
        audio, code, reason = _collect(ws)
    assert audio == b""
    assert code == 1011
    assert "no healthy provider" in reason


def test_provider_failure_closes_1011(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
):
    async def stream(
        voice: str, text: str, **kwargs: Any
    ) -> AsyncIterator[TTSAudioChunk]:
        raise RuntimeError("secret detail")
        yield

    monkeypatch.setattr(stream_route, "stream_utterance", stream)
    with client.websocket_connect("/v1/tts/stream?voice=v") as ws:
        ws.send_text("hi")
        ws.send_bytes(b"\x00")
        _, code, reason = _collect(ws)
    assert code == 1011
    assert reason == "speech failed"


@pytest.mark.parametrize(
    "chunks", [[], [TTSAudioChunk(pcm=[], sample_rate=24000)]], ids=["none", "empty"]
)
def test_no_speech_is_an_error_not_flushed_silence(
    client: TestClient, monkeypatch: pytest.MonkeyPatch, chunks: list[TTSAudioChunk]
):
    """A provider that ends without PCM must not pass as success just
    because the encoder flush emits a silent page."""

    async def stream(
        voice: str, text: str, **kwargs: Any
    ) -> AsyncIterator[TTSAudioChunk]:
        for chunk in chunks:
            yield chunk

    monkeypatch.setattr(stream_route, "stream_utterance", stream)
    with client.websocket_connect("/v1/tts/stream?voice=v") as ws:
        ws.send_text("hi")
        ws.send_bytes(b"\x00")
        audio, code, reason = _collect(ws)
    assert (audio, code, reason) == (b"", 1011, "no audio")


def test_one_short_chunk_is_flushed_not_refused(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
):
    """Genuine PCM shorter than the encoder's lookahead still gets out."""

    async def stream(
        voice: str, text: str, **kwargs: Any
    ) -> AsyncIterator[TTSAudioChunk]:
        yield TTSAudioChunk(pcm=[0.1] * 480, sample_rate=24000)

    monkeypatch.setattr(stream_route, "stream_utterance", stream)
    with client.websocket_connect("/v1/tts/stream?voice=v") as ws:
        ws.send_text("hi")
        ws.send_bytes(b"\x00")
        audio, code, _ = _collect(ws)
    assert audio.startswith(b"OggS") and code == 1000


@pytest.mark.parametrize("query,frames", [("", ["hi"]), ("?voice=v", [])])
def test_missing_voice_or_text_is_refused(
    client: TestClient, monkeypatch: pytest.MonkeyPatch, query: str, frames: list[str]
):
    async def stream(  # pragma: no cover - must not run
        *args: Any, **kwargs: Any
    ) -> AsyncIterator[TTSAudioChunk]:
        raise AssertionError("synthesized without voice/text")
        yield

    monkeypatch.setattr(stream_route, "stream_utterance", stream)
    with client.websocket_connect(f"/v1/tts/stream{query}") as ws:
        for frame in frames:
            ws.send_text(frame)
        try:
            ws.send_bytes(b"\x00")
        except WebSocketDisconnect:
            pass
        _, code, _ = _collect(ws)
    assert code == 1008


def test_moshi_path_maps_back_to_its_catalog_voice(monkeypatch: pytest.MonkeyPatch):
    rows = [
        SimpleNamespace(
            voice_id="vctk-p303", config={"path_on_server": "vctk/p303_023.wav"}
        ),
    ]
    store = SimpleNamespace(voices=lambda provider: rows if provider == "moshi" else [])
    monkeypatch.setattr("bawthub.tts.settings.get_store", lambda: store)
    assert stream_route.request_voice("vctk/p303_023.wav") == "vctk-p303"
    assert stream_route.request_voice("unknown/x.wav") == "unknown/x.wav"
    assert stream_route.request_voice("pocket:alba") == "pocket:alba"
