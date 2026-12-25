"""OpenAI-compatible /v1/audio/speech; fake provider, no live synthesis."""

import io
import threading
import wave
from typing import Any, cast

import av
import numpy as np
import pytest
from av.container import InputContainer
from fastapi import FastAPI
from fastapi.testclient import TestClient

from bawthub.tts import openai_speech_route as route
from bawthub.tts.base_provider import TTSAudioChunk
from bawthub.tts.utterance import VoiceUnavailableError


class SpeechClient(TestClient):
    calls: list[tuple[str, str, dict[str, Any]]]


RATE = 48000
TONE = (0.3 * np.sin(np.linspace(0, 2 * np.pi * 440, RATE))).astype(np.float32)


@pytest.fixture
def client(monkeypatch: pytest.MonkeyPatch) -> SpeechClient:
    calls: list[tuple[str, str, dict[str, Any]]] = []

    async def stream(voice: str, text: str, **kwargs: Any):
        calls.append((voice, text, kwargs))
        if voice == "missing":
            raise VoiceUnavailableError(voice, "no such voice")
        yield TTSAudioChunk(pcm=TONE.tolist(), sample_rate=RATE)

    monkeypatch.setattr(route, "stream_utterance", stream)
    app = FastAPI()
    app.include_router(route.router)
    test_client = SpeechClient(app)
    test_client.calls = calls
    return test_client


def speak(client: SpeechClient, **body: Any):
    return client.post(
        "/v1/audio/speech",
        json={"model": "tts-1", "input": "hello", "voice": "v", **body},
    )


def decoded_seconds(data: bytes) -> float:
    container = cast(InputContainer, av.open(io.BytesIO(data)))
    try:
        samples = sum(frame.samples for frame in container.decode(audio=0))
        return samples / container.streams.audio[0].rate
    finally:
        container.close()


@pytest.mark.parametrize(
    "fmt,media,codec",
    [
        ("mp3", "audio/mpeg", "mp3"),
        ("opus", "audio/ogg", "opus"),
        ("aac", "audio/aac", "aac"),
        ("flac", "audio/flac", "flac"),
    ],
)
def test_encoded_formats_decode_to_the_utterance(
    client: SpeechClient, fmt: str, media: str, codec: str
):
    response = speak(client, response_format=fmt)
    assert response.status_code == 200
    assert response.headers["content-type"] == media
    with cast(InputContainer, av.open(io.BytesIO(response.content))) as container:
        assert container.streams.audio[0].codec_context.name.startswith(
            codec
        )  # mp3 decodes as mp3float
    assert decoded_seconds(response.content) == pytest.approx(1.0, abs=0.1)


def test_default_format_is_mp3_and_uses_the_strict_shared_path(client: SpeechClient):
    response = speak(client)
    assert response.headers["content-type"] == "audio/mpeg"
    assert client.calls == [("v", "hello", {"strict": True})]


def test_wav_keeps_the_provider_rate(client: SpeechClient):
    response = speak(client, response_format="wav")
    with wave.open(io.BytesIO(response.content), "rb") as wav:
        assert (wav.getnchannels(), wav.getsampwidth(), wav.getframerate()) == (
            1,
            2,
            RATE,
        )
        assert wav.getnframes() == RATE


def test_pcm_is_raw_24k_s16le_mono(client: SpeechClient):
    response = speak(client, response_format="pcm")
    assert response.headers["content-type"] == "audio/pcm"
    samples = np.frombuffer(response.content, dtype="<i2")
    assert abs(samples.size - 24000) < 200
    assert 0.2 * 32767 < np.abs(samples).max() <= 32767


def test_pcm_at_24k_passes_through():
    audio = np.array([0.0, 0.5, -0.5], dtype=np.float32)
    assert np.frombuffer(route.encode(audio, 24000, "pcm"), "<i2").tolist() == [
        0,
        16383,
        -16383,
    ]


@pytest.mark.parametrize(
    "body,status",
    [
        ({"response_format": "ogg"}, 422),
        ({"input": ""}, 422),
        ({"input": "   "}, 422),
        ({"voice": "missing"}, 503),
        ({"voice": {"id": " "}}, 422),
        ({"voice": {}}, 422),
        ({"voice": ""}, 422),
        ({"voice": "v" * 513}, 422),
        ({"voice": {"id": "v" * 513}}, 422),
        ({"speed": 9}, 422),
        ({"stream_format": "sse"}, 400),
    ],
)
def test_bad_requests(client: SpeechClient, body: dict[str, Any], status: int):
    assert speak(client, **body).status_code == status


def test_voice_object_and_ignored_options(client: SpeechClient):
    response = speak(
        client,
        voice={"id": "v"},
        speed=1.5,
        instructions="cheerful",
        stream_format="audio",
    )
    assert response.status_code == 200
    assert client.calls == [("v", "hello", {"strict": True})]


def test_unknown_voice_is_never_substituted(client: SpeechClient):
    response = speak(client, voice="missing")
    assert response.status_code == 503
    assert "no such voice" in response.text


def test_route_is_mounted_on_the_backend():
    from bawthub.main_websocket import app

    assert "/v1/audio/speech" in {getattr(r, "path", "") for r in app.routes}


def test_encoding_runs_off_the_call_loop(
    client: SpeechClient, monkeypatch: pytest.MonkeyPatch
):
    ran_on: dict[str, int] = {}
    pcm, encode = route.buffered_pcm, route.encode

    async def on_loop(stream: Any):
        ran_on["loop"] = threading.get_ident()
        return await pcm(stream)

    def in_thread(*args: Any):
        ran_on["encode"] = threading.get_ident()
        return encode(*args)

    monkeypatch.setattr(route, "buffered_pcm", on_loop)
    monkeypatch.setattr(route, "encode", in_thread)
    assert speak(client, response_format="wav").status_code == 200
    assert ran_on["encode"] != ran_on["loop"]
