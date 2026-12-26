"""Home Assistant custom components (TASK-2265), with homeassistant stubbed.

Home Assistant isn't a project dependency, so the minimal surface these
modules import is faked here.
"""

from __future__ import annotations

import asyncio
import enum
import importlib.util
import sys
import time
from collections.abc import AsyncGenerator
from dataclasses import dataclass
from pathlib import Path
from types import ModuleType
from typing import Any
from unittest.mock import MagicMock

import msgpack
import numpy as np
import pytest

REPO = Path(__file__).resolve().parents[1]
COMPONENTS = REPO / "integrations" / "home_assistant" / "custom_components"


@dataclass
class _Voice:
    voice_id: str
    name: str


@dataclass
class _SpeechResult:
    text: str | None
    result: Any


class _State(enum.Enum):
    SUCCESS = "success"
    ERROR = "error"


@pytest.fixture
def ha(monkeypatch: pytest.MonkeyPatch) -> None:
    stt = MagicMock()
    stt.Provider = object
    stt.SpeechResult = _SpeechResult
    stt.SpeechResultState = _State
    models = MagicMock()
    models.Voice = _Voice
    core = MagicMock()
    core.callback = lambda f: f
    components = MagicMock()
    components.stt = stt
    for name, module in {
        "voluptuous": MagicMock(),
        "homeassistant": MagicMock(),
        "homeassistant.components": components,
        "homeassistant.components.tts.entity": MagicMock(),
        "homeassistant.components.tts.models": models,
        "homeassistant.core": core,
        "homeassistant.exceptions": MagicMock(),
        "homeassistant.helpers.typing": MagicMock(),
    }.items():
        monkeypatch.setitem(sys.modules, name, module)


def _load(name: str) -> ModuleType:
    spec = importlib.util.spec_from_file_location(
        f"_ha_{name}", COMPONENTS / name / f"{name.split('_')[1]}.py"
    )
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


# ── TTS ───────────────────────────────────────────────────────────────────


def test_voices_url_keeps_the_port(ha: None) -> None:
    tts = _load("bawthub_tts")
    assert (
        tts._derive_voices_url("wss://host:8443/api/v1/tts/stream")
        == "https://host:8443/api/v1/tts/voices?provider=moshi"
    )


def test_unknown_voice_refetches_catalog_once_per_cache_period(
    ha: None, monkeypatch: pytest.MonkeyPatch
) -> None:
    tts = _load("bawthub_tts")
    downloads: list[str] = []

    def fake_download(url: str, *_a: Any) -> tuple[list[Any], dict[str, str]]:
        downloads.append(url)
        return [_Voice("moshi-a", "a")], {"moshi-a": "vctk/a.wav"}

    monkeypatch.setattr(tts, "_download_voice_catalog", fake_download)
    monkeypatch.setattr(tts, "_build_ws_url", lambda *_a: "ws://x")
    hass = MagicMock()

    async def executor(fn: Any, *args: Any) -> Any:
        return fn(*args)

    hass.async_add_executor_job = executor
    engine = tts.BawtHubStreamingEngine(
        hass, "en-US", "ws://h/api/v1/tts/stream", "nova", "1.5", "http://h/v"
    )
    request = MagicMock()
    request.options = {"voice": "pocket-only"}

    async def go() -> None:
        for _ in range(3):
            await engine.async_stream_tts_audio(request)

    asyncio.run(go())
    assert len(downloads) == 1
    engine._voice_cache_until = time.monotonic() - 1  # expiry still refreshes
    asyncio.run(go())
    assert len(downloads) == 2


# ── STT ───────────────────────────────────────────────────────────────────


def test_abandoned_pcm_generator_kills_the_converter(
    ha: None, monkeypatch: pytest.MonkeyPatch
) -> None:
    stt = _load("bawthub_stt")
    real_exec = asyncio.create_subprocess_exec
    procs: list[asyncio.subprocess.Process] = []

    async def cat_exec(*_cmd: str, **kw: Any) -> asyncio.subprocess.Process:
        proc = await real_exec("cat", **kw)  # stands in for ffmpeg
        procs.append(proc)
        return proc

    monkeypatch.setattr(stt.asyncio, "create_subprocess_exec", cat_exec)

    async def endless() -> AsyncGenerator[bytes]:
        yield b"\0" * stt.FRAME_BYTES
        await asyncio.Event().wait()  # the mic never ends

    meta = MagicMock()
    meta.sample_rate = 24000
    meta.channel = 1

    async def go() -> None:
        frames = stt._audio_to_pcm_frames(meta, endless())
        await anext(frames)
        await asyncio.wait_for(frames.aclose(), timeout=5)

    asyncio.run(go())
    assert procs and procs[0].returncode is not None


def test_drop_mid_utterance_is_an_error_not_a_partial_command(
    ha: None, monkeypatch: pytest.MonkeyPatch
) -> None:
    stt = _load("bawthub_stt")

    async def frames(*_a: Any) -> AsyncGenerator[np.ndarray]:
        for _ in range(3):
            yield np.zeros(stt.FRAME_SAMPLES, dtype=np.int16)

    class FakeWS:
        def __init__(self) -> None:
            self.replies = [
                msgpack.packb({"type": "Ready"}),
                msgpack.packb({"type": "Word", "text": "turn"}),
            ]
            self.sent = 0

        async def __aenter__(self) -> FakeWS:
            return self

        async def __aexit__(self, *_a: object) -> None:
            return None

        async def recv(self) -> bytes:
            if self.replies:
                return self.replies.pop(0)
            await asyncio.Event().wait()
            raise AssertionError

        async def send(self, _data: bytes) -> None:
            self.sent += 1
            await asyncio.sleep(0.01)
            if self.sent == 2:
                raise ConnectionError("dropped")

    monkeypatch.setattr(stt, "_audio_to_pcm_frames", frames)
    monkeypatch.setattr(stt.websockets, "connect", lambda *_a, **_k: FakeWS())
    provider = stt.BawtHubSTTProvider("ws://h", "en-US")

    async def no_audio() -> AsyncGenerator[bytes]:
        if False:
            yield b""

    result = asyncio.run(provider.async_process_audio_stream(MagicMock(), no_audio()))
    assert result.result is _State.ERROR
    assert result.text is None


def test_server_error_after_a_partial_word_is_an_error(
    ha: None, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Codex F1: Ready -> Word -> Error with every send succeeding."""
    stt = _load("bawthub_stt")

    async def frames(*_a: Any) -> AsyncGenerator[np.ndarray]:
        for _ in range(3):
            yield np.zeros(stt.FRAME_SAMPLES, dtype=np.int16)

    class FakeWS:
        def __init__(self) -> None:
            self.replies = [
                msgpack.packb({"type": "Ready"}),
                msgpack.packb({"type": "Word", "text": "turn on"}),
                msgpack.packb({"type": "Error", "message": "ASR failed mid-utterance"}),
            ]

        async def __aenter__(self) -> FakeWS:
            return self

        async def __aexit__(self, *_a: object) -> None:
            return None

        async def recv(self) -> bytes:
            if self.replies:
                return self.replies.pop(0)
            await asyncio.Event().wait()
            raise AssertionError

        async def send(self, _data: bytes) -> None:
            await asyncio.sleep(0.01)

    monkeypatch.setattr(stt, "_audio_to_pcm_frames", frames)
    monkeypatch.setattr(stt.websockets, "connect", lambda *_a, **_k: FakeWS())
    provider = stt.BawtHubSTTProvider("ws://h", "en-US")

    async def no_audio() -> AsyncGenerator[bytes]:
        if False:
            yield b""

    result = asyncio.run(provider.async_process_audio_stream(MagicMock(), no_audio()))
    assert result.result is _State.ERROR
    assert result.text is None


def test_a_late_last_word_before_the_marker_is_kept(
    ha: None, monkeypatch: pytest.MonkeyPatch
) -> None:
    """TASK-4035: the server answers the marker 0.5 s of audio after it, but can
    need 2 s of audio after the speech to name the last word."""
    stt = _load("bawthub_stt")

    async def frames(*_a: Any) -> AsyncGenerator[np.ndarray]:
        yield np.zeros(stt.FRAME_SAMPLES, dtype=np.int16)

    class FakeWS:
        def __init__(self) -> None:
            self.replies: asyncio.Queue[bytes | None] = asyncio.Queue()
            self.reply({"type": "Ready"})
            self.reply({"type": "Word", "text": "lights"})
            self.marker: int | None = None
            self.heard = 0
            self.marker_at = 0

        def reply(self, message: dict[str, Any]) -> None:
            self.replies.put_nowait(msgpack.packb(message))

        async def __aenter__(self) -> FakeWS:
            return self

        async def __aexit__(self, *_a: object) -> None:
            return None

        async def recv(self) -> bytes | None:
            return await self.replies.get()

        async def send(self, data: bytes) -> None:
            message = msgpack.unpackb(data)
            if message["type"] == "Marker":
                self.marker, self.marker_at = message["id"], self.heard
                return
            self.heard += 1
            if self.heard == 1 + 20:  # the speech frame, then 1.6 s
                self.reply({"type": "Word", "text": "off"})
            if self.marker is not None and self.heard == self.marker_at + 6:
                self.reply({"type": "Marker", "id": self.marker})

    monkeypatch.setattr(stt, "_audio_to_pcm_frames", frames)
    monkeypatch.setattr(stt.websockets, "connect", lambda *_a, **_k: FakeWS())
    provider = stt.BawtHubSTTProvider("ws://h", "en-US")

    async def no_audio() -> AsyncGenerator[bytes]:
        if False:
            yield b""

    result = asyncio.run(provider.async_process_audio_stream(MagicMock(), no_audio()))
    assert result.result is _State.SUCCESS
    assert result.text == "lights off"


def test_abandoned_converter_with_paused_stdout_still_cleans_up(
    ha: None, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Codex F2: 1 MiB through cat with a slow consumer pauses stdout."""
    stt = _load("bawthub_stt")
    real_exec = asyncio.create_subprocess_exec
    procs: list[asyncio.subprocess.Process] = []

    async def cat_exec(*_cmd: str, **kw: Any) -> asyncio.subprocess.Process:
        proc = await real_exec("cat", **kw)
        procs.append(proc)
        return proc

    monkeypatch.setattr(stt.asyncio, "create_subprocess_exec", cat_exec)

    async def big() -> AsyncGenerator[bytes]:
        for _ in range(16):
            yield b"\0" * 65536
        await asyncio.Event().wait()

    meta = MagicMock()
    meta.sample_rate = 24000
    meta.channel = 1

    async def go() -> None:
        frames = stt._audio_to_pcm_frames(meta, big())
        await anext(frames)
        await asyncio.sleep(0.5)  # slow consumer: cat fills stdout and pauses
        await asyncio.wait_for(frames.aclose(), timeout=5)

    asyncio.run(go())
    assert procs and procs[0].returncode is not None


def test_alternating_missing_voices_fetch_the_catalog_once_each(
    ha: None, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Codex F4: pocket-a, pocket-b, pocket-a, pocket-b inside one TTL."""
    tts = _load("bawthub_tts")
    downloads: list[str] = []

    def fake_download(url: str, *_a: Any) -> tuple[list[Any], dict[str, str]]:
        downloads.append(url)
        return [_Voice("moshi-a", "a")], {"moshi-a": "vctk/a.wav"}

    monkeypatch.setattr(tts, "_download_voice_catalog", fake_download)
    monkeypatch.setattr(tts, "_build_ws_url", lambda *_a: "ws://x")
    hass = MagicMock()

    async def executor(fn: Any, *args: Any) -> Any:
        return fn(*args)

    hass.async_add_executor_job = executor
    engine = tts.BawtHubStreamingEngine(
        hass, "en-US", "ws://h/api/v1/tts/stream", "nova", "1.5", "http://h/v"
    )

    async def go() -> None:
        for voice in ["pocket-a", "pocket-b", "pocket-a", "pocket-b"]:
            request = MagicMock()
            request.options = {"voice": voice}
            await engine.async_stream_tts_audio(request)

    asyncio.run(go())
    assert len(downloads) == 2


def test_proxy_token_is_sent_on_the_catalog_and_stream(
    ha: None, monkeypatch: pytest.MonkeyPatch
) -> None:
    """TASK-2235: a configured proxy_token rides on both backend calls."""
    tts = _load("bawthub_tts")
    seen: dict[str, Any] = {}

    def fake_urlopen(req: Any, timeout: float) -> Any:
        seen["catalog"] = dict(req.header_items())
        raise OSError("stop")

    monkeypatch.setattr(tts, "urlopen", fake_urlopen)
    with pytest.raises(OSError):
        tts._download_voice_catalog("http://h/v", {tts.PROXY_TOKEN_HEADER: "s3"})
    assert seen["catalog"].get("X-bawthub-voice-proxy-token") == "s3"

    hass = MagicMock()
    with_token = tts.BawtHubStreamingEngine(
        hass, "en-US", "ws://h", "nova", "1.5", "http://h/v", proxy_token=" s3 "
    )
    without = tts.BawtHubStreamingEngine(
        hass, "en-US", "ws://h", "nova", "1.5", "http://h/v"
    )
    assert with_token._headers[tts.PROXY_TOKEN_HEADER] == "s3"
    assert tts.PROXY_TOKEN_HEADER not in without._headers
    assert without._headers == tts.API_HEADERS
