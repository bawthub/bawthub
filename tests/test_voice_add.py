"""TASK-1797: hear a voice before adding it; clone references are trimmed."""

import io
import struct
import wave
from collections import OrderedDict
from collections.abc import AsyncIterator, Callable

import httpx
import numpy as np
import pytest
import soundfile as sf
from fastapi import FastAPI

from bawthub.tts import voice_add_route
from bawthub.tts.base_provider import TTSAudioChunk
from bawthub.tts.reference_trim import speech_onset, trim_leading_silence
from bawthub.tts.utterance import VoiceUnavailableError

RATE = 24000


def recording(silence_s: float, speech_s: float = 3.5, rate: int = RATE) -> bytes:
    t = np.arange(int(rate * speech_s)) / rate
    speech = 0.2 * np.sin(2 * np.pi * 220 * t)
    audio = np.concatenate([np.zeros(int(rate * silence_s)), speech]).astype(np.float32)
    out = io.BytesIO()
    sf.write(out, audio, rate, format="WAV", subtype="PCM_16")
    return out.getvalue()


@pytest.fixture
def anyio_backend() -> str:
    return "asyncio"


def test_trim_keeps_sixty_ms_before_speech():
    trimmed = trim_leading_silence(recording(0.9))
    samples, rate = sf.read(io.BytesIO(trimmed), always_2d=True)
    assert rate == RATE
    assert speech_onset(samples, rate) == int(0.06 * RATE)
    assert sf.info(io.BytesIO(trimmed)).subtype == "PCM_16"


def test_tight_silent_and_unreadable_references_are_byte_identical():
    tight = recording(0.0)
    assert trim_leading_silence(tight) is tight
    silent = io.BytesIO()
    sf.write(silent, np.zeros(RATE * 4, dtype=np.float32), RATE, format="WAV")
    assert trim_leading_silence(silent.getvalue()) == silent.getvalue()
    assert trim_leading_silence(b"RIFFnot-a-wav") == b"RIFFnot-a-wav"


@pytest.fixture
async def api() -> AsyncIterator[httpx.AsyncClient]:
    app = FastAPI()
    app.include_router(voice_add_route.router)
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app), base_url="http://test"
    ) as client:
        yield client


def pocket_worker(
    monkeypatch: pytest.MonkeyPatch, handler: Callable[[httpx.Request], httpx.Response]
) -> list[httpx.Request]:
    seen: list[httpx.Request] = []

    def record(request: httpx.Request) -> httpx.Response:
        seen.append(request)
        return handler(request)

    monkeypatch.setattr(
        voice_add_route,
        "pocket_client",
        lambda: httpx.AsyncClient(
            transport=httpx.MockTransport(record), base_url="http://worker"
        ),
    )
    return seen


def pcm_response(samples: list[float]) -> httpx.Response:
    return httpx.Response(
        200,
        content=struct.pack(f"<{len(samples)}f", *samples),
        headers={"x-audio-format": "pcm_f32le", "x-audio-sample-rate": "24000"},
    )


async def audition_pocket(api: httpx.AsyncClient, reference: bytes):
    return await api.post(
        "/v1/tts/audition/pocket",
        data={"text": "Hello there."},
        files={"reference": ("ref.wav", reference, "audio/wav")},
    )


@pytest.mark.anyio
async def test_pocket_audition_sends_trimmed_reference_and_returns_wav(
    api: httpx.AsyncClient, monkeypatch: pytest.MonkeyPatch
):
    seen = pocket_worker(monkeypatch, lambda _: pcm_response([0.0, 0.5, -0.5] * 800))
    original = recording(0.9)
    response = await audition_pocket(api, original)
    assert response.status_code == 200, response.text
    assert response.headers["content-type"] == "audio/wav"
    with wave.open(io.BytesIO(response.content), "rb") as wav:
        assert wav.getframerate() == 24000 and wav.getnframes() == 2400
    assert len(seen) == 1 and seen[0].url.path == "/v1/preview"
    body = seen[0].content
    assert trim_leading_silence(original) in body and original not in body


@pytest.mark.anyio
@pytest.mark.parametrize(
    ("worker_status", "expected"),
    [(404, 503), (422, 422), (429, 429), (503, 503), (500, 502)],
)
async def test_pocket_audition_errors_are_errors(
    api: httpx.AsyncClient,
    monkeypatch: pytest.MonkeyPatch,
    worker_status: int,
    expected: int,
):
    pocket_worker(
        monkeypatch, lambda _: httpx.Response(worker_status, json={"detail": "nope"})
    )
    response = await audition_pocket(api, recording(0.1))
    assert response.status_code == expected
    if worker_status == 404:
        assert response.json()["detail"] == (
            "Pocket previews need a service update — coming soon."
        )


@pytest.mark.anyio
async def test_pocket_audition_rejects_malformed_audio(
    api: httpx.AsyncClient, monkeypatch: pytest.MonkeyPatch
):
    pocket_worker(
        monkeypatch,
        lambda _: httpx.Response(
            200, content=b"abc", headers={"x-audio-format": "pcm_f32le"}
        ),
    )
    assert (await audition_pocket(api, recording(0.1))).status_code == 502


class FakeTemplate:
    def __init__(self, available: bool):
        self.available = available

    async def probe_availability(self) -> bool:
        return self.available


class FakeRegistry:
    def __init__(self, templates: dict[str, FakeTemplate]):
        self.templates = templates

    def get_template(self, name: str):
        return self.templates.get(name)


def engine(monkeypatch: pytest.MonkeyPatch, templates: dict[str, FakeTemplate]):
    calls: list[tuple[str, str]] = []

    async def stream(
        template: FakeTemplate, voice: str, text: str, **_kwargs: object
    ) -> AsyncIterator[TTSAudioChunk]:
        calls.append((voice, text))
        yield TTSAudioChunk(pcm=[0.1] * 2400, sample_rate=24000)

    monkeypatch.setattr(
        voice_add_route, "get_registry", lambda: FakeRegistry(templates)
    )
    monkeypatch.setattr(voice_add_route, "stream_engine_voice", stream)
    return calls


@pytest.mark.anyio
async def test_audition_renders_the_named_engine_voice(
    api: httpx.AsyncClient, monkeypatch: pytest.MonkeyPatch
):
    calls = engine(monkeypatch, {"moshi": FakeTemplate(True)})
    checked: list[str] = []

    async def has_embedding(voice_id: str, engine_voice: str):
        checked.append(engine_voice)

    monkeypatch.setattr(voice_add_route, "require_moshi_embedding", has_embedding)
    response = await api.post(
        "/v1/tts/audition",
        json={"provider": "moshi", "voice": "vctk/p233_023.wav", "text": "Hi."},
    )
    assert response.status_code == 200, response.text
    assert calls == [("vctk/p233_023.wav", "Hi.")]
    assert checked == ["vctk/p233_023.wav"]


@pytest.mark.anyio
async def test_audition_never_substitutes_a_voice(
    api: httpx.AsyncClient, monkeypatch: pytest.MonkeyPatch
):
    calls = engine(
        monkeypatch, {"moshi": FakeTemplate(True), "azure": FakeTemplate(False)}
    )

    async def missing(voice_id: str, engine_voice: str):
        raise VoiceUnavailableError(voice_id, "no embedding for this recording")

    monkeypatch.setattr(voice_add_route, "require_moshi_embedding", missing)
    no_embedding = await api.post(
        "/v1/tts/audition", json={"provider": "moshi", "voice": "x.wav", "text": "Hi."}
    )
    assert no_embedding.status_code == 503
    assert "no embedding" in no_embedding.json()["detail"]
    down = await api.post(
        "/v1/tts/audition",
        json={"provider": "azure", "voice": "en-US-X", "text": "Hi."},
    )
    assert down.status_code == 503
    grok_down = await api.post(
        "/v1/tts/audition", json={"provider": "grok", "voice": "x", "text": "Hi."}
    )
    assert grok_down.status_code == 503
    assert calls == []


@pytest.mark.anyio
async def test_grok_audition_renders_only_the_requested_engine_voice(
    api: httpx.AsyncClient, monkeypatch: pytest.MonkeyPatch
):
    calls = engine(monkeypatch, {"grok": FakeTemplate(True)})
    response = await api.post(
        "/v1/tts/audition",
        json={"provider": "grok", "voice": "catalog-voice", "text": "Hello."},
    )
    assert response.status_code == 200, response.text
    assert calls == [("catalog-voice", "Hello.")]


class NamedTemplate:
    def __init__(self, provider_name: str):
        self.provider_name = provider_name


def preview_voices(
    monkeypatch: pytest.MonkeyPatch, owners: dict[str, tuple[str, str]]
) -> list[tuple[str, str]]:
    """Listed voice id -> (provider, engine voice); anything else is unavailable."""
    calls = engine(monkeypatch, {})
    monkeypatch.setattr(voice_add_route, "preview_cache", OrderedDict())

    async def select(voice_id: str, **_kwargs: object):
        if voice_id not in owners:
            raise VoiceUnavailableError(voice_id, "no healthy provider owns this voice")
        provider, engine_voice = owners[voice_id]
        return NamedTemplate(provider), engine_voice

    monkeypatch.setattr(voice_add_route, "select_voice_template", select)
    return calls


@pytest.mark.anyio
async def test_preview_plays_the_fixed_line_once_per_engine_voice(
    api: httpx.AsyncClient, monkeypatch: pytest.MonkeyPatch
):
    calls = preview_voices(
        monkeypatch,
        {
            "andrew": ("azure", "en-US-AndrewNeural"),
            "alias": ("azure", "en-US-AndrewNeural"),
        },
    )
    first = await api.post("/v1/tts/voice-sample", json={"voice": "andrew"})
    assert first.status_code == 200, first.text
    assert first.headers["content-type"] == "audio/wav"
    again = await api.post("/v1/tts/voice-sample", json={"voice": "andrew"})
    alias = await api.post("/v1/tts/voice-sample", json={"voice": "alias"})
    assert again.content == first.content == alias.content
    assert calls == [("en-US-AndrewNeural", voice_add_route.PREVIEW_TEXT)]


@pytest.mark.anyio
async def test_preview_speaks_the_line_it_is_given(
    api: httpx.AsyncClient, monkeypatch: pytest.MonkeyPatch
):
    calls = preview_voices(monkeypatch, {"alba": ("pocket", "alba")})
    for text in ("My own line.", "My own line.", "Another.", "  "):
        response = await api.post(
            "/v1/tts/voice-sample", json={"voice": "alba", "text": text}
        )
        assert response.status_code == 200, response.text
    assert calls == [
        ("alba", "My own line."),
        ("alba", "Another."),
        ("alba", voice_add_route.PREVIEW_TEXT),
    ]


@pytest.mark.anyio
async def test_preview_never_substitutes_an_unavailable_voice(
    api: httpx.AsyncClient, monkeypatch: pytest.MonkeyPatch
):
    calls = preview_voices(monkeypatch, {})
    response = await api.post("/v1/tts/voice-sample", json={"voice": "sleeping"})
    assert response.status_code == 503
    assert "no healthy provider" in response.json()["detail"]
    blank = await api.post("/v1/tts/voice-sample", json={"voice": "  "})
    assert blank.status_code == 422
    assert calls == []


@pytest.mark.anyio
async def test_preview_cache_is_bounded(
    api: httpx.AsyncClient, monkeypatch: pytest.MonkeyPatch
):
    size = voice_add_route.PREVIEW_CACHE_SIZE
    calls = preview_voices(
        monkeypatch, {f"v{i}": ("moshi", f"v{i}.wav") for i in range(size + 1)}
    )
    for i in range(size + 1):
        assert (
            await api.post("/v1/tts/voice-sample", json={"voice": f"v{i}"})
        ).status_code == 200
    assert len(voice_add_route.preview_cache) == size
    await api.post("/v1/tts/voice-sample", json={"voice": "v0"})
    assert len(calls) == size + 2, "the oldest clip was dropped and renders again"


def test_assembled_app_routes_each_tts_post_to_one_handler():
    """The fixed-line sample must not shadow /v1/tts/preview (custom text)."""
    from fastapi.routing import APIRoute

    from bawthub.main_websocket import app

    owners: dict[str, list[str]] = {}
    for route in app.routes:
        if isinstance(route, APIRoute) and "POST" in route.methods:
            owners.setdefault(route.path, []).append(route.endpoint.__name__)
    assert owners["/v1/tts/preview"] == ["tts_preview"]
    assert owners["/v1/tts/voice-sample"] == ["voice_sample"]
    shadowed = {path: names for path, names in owners.items() if len(names) > 1}
    assert not shadowed


def test_trim_non_wav_subtype_reference_writes_pcm16_wav():
    t = np.arange(int(RATE * 3.5)) / RATE
    audio = np.concatenate(
        [np.zeros(int(RATE * 0.9)), 0.2 * np.sin(2 * np.pi * 220 * t)]
    )
    ogg = io.BytesIO()
    sf.write(ogg, audio.astype(np.float32), RATE, format="OGG", subtype="VORBIS")
    trimmed = trim_leading_silence(ogg.getvalue())
    info = sf.info(io.BytesIO(trimmed))
    assert (info.format, info.subtype) == ("WAV", "PCM_16")
    assert info.duration < 3.9
