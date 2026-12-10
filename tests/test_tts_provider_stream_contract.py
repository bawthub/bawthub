"""TASK-2265: Azure/Grok honour paced=False; engine errors raise, not EOS."""

import asyncio
from collections.abc import Callable
from types import SimpleNamespace
from typing import Any

import msgpack
import pytest

import bawthub.tts.settings as tts_settings
from bawthub.tts.azure_provider import AzureTTSProvider
from bawthub.tts.base_provider import TTSAudioChunk, TTSProviderError
from bawthub.tts.grok_provider import GrokTTSProvider
from bawthub.tts.moshi_provider import MoshiTTSProvider
from bawthub.tts.settings.models import GrokSettings


@pytest.fixture(autouse=True)
def _no_db(  # pyright: ignore[reportUnusedFunction]
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(
        tts_settings,
        "get_store",
        lambda: SimpleNamespace(get=lambda _cls: GrokSettings()),
    )


def _azure(**kw: Any) -> AzureTTSProvider:
    return AzureTTSProvider(speech_key="k", speech_region="r", **kw)


def _grok(**kw: Any) -> GrokTTSProvider:
    return GrokTTSProvider(api_key="k", **kw)


def _chunk() -> TTSAudioChunk:
    return TTSAudioChunk(pcm=[0.0] * 480, sample_rate=24000)


async def _collect(provider: object) -> list[object]:
    return [m async for m in provider]  # type: ignore[attr-defined]


@pytest.mark.asyncio
@pytest.mark.parametrize("factory", [_azure, _grok])
async def test_unpaced_session_releases_future_audio_immediately(
    factory: Callable[..., Any],
) -> None:
    template = factory()
    session = template.new_session(paced=False)
    assert session.paced is False
    session._enqueue_paced(
        _chunk(), 30.0
    )  # 30 s in the future  # pyright: ignore[reportPrivateUsage]
    session._enqueue_paced(_chunk(), 60.0)  # pyright: ignore[reportPrivateUsage]
    session._eos_signaled = True
    out = await asyncio.wait_for(_collect(session), 1)
    assert len(out) == 2


@pytest.mark.asyncio
@pytest.mark.parametrize("factory", [_azure, _grok])
async def test_paced_session_still_gates_future_audio(
    factory: Callable[..., Any],
) -> None:
    session = factory().new_session()
    session._enqueue_paced(_chunk(), 30.0)  # pyright: ignore[reportPrivateUsage]
    session._eos_signaled = True
    with pytest.raises(TimeoutError):
        await asyncio.wait_for(_collect(session), 0.2)


@pytest.mark.asyncio
async def test_azure_cancellation_raises_after_draining_audio() -> None:
    session = _azure()
    session._enqueue_paced(_chunk(), 0.0)  # pyright: ignore[reportPrivateUsage]
    session._fail_and_signal_eos()  # pyright: ignore[reportPrivateUsage]
    seen: list[object] = []
    with pytest.raises(TTSProviderError):
        async for msg in session:
            seen.append(msg)
    assert len(seen) == 1


@pytest.mark.asyncio
async def test_azure_drain_failure_raises() -> None:
    session = _azure()
    session._sdk = SimpleNamespace(  # pyright: ignore[reportPrivateUsage]
        ResultReason=SimpleNamespace(SynthesizingAudioCompleted="done")
    )
    future = SimpleNamespace(
        get=lambda: SimpleNamespace(reason="canceled", cancellation_details=None)
    )
    await session._drain_speak(future)  # pyright: ignore[reportPrivateUsage]
    with pytest.raises(TTSProviderError):
        await _collect(session)


@pytest.mark.asyncio
async def test_azure_input_write_failure_raises() -> None:
    def boom(_text: str) -> None:
        raise OSError("closed")

    session = _azure()
    session._request = SimpleNamespace(input_stream=SimpleNamespace(write=boom))  # pyright: ignore[reportPrivateUsage]
    await session.send("hello")
    with pytest.raises(TTSProviderError):
        await asyncio.wait_for(_collect(session), 1)


class _FakeWS:
    def __init__(self, frames: list[str | bytes], fail_send: bool = False) -> None:
        self._frames = frames
        self._fail_send = fail_send

    async def send(self, _data: str) -> None:
        if self._fail_send:
            raise OSError("broken pipe")

    def __aiter__(self):
        return self._gen()

    async def _gen(self):
        for frame in self._frames:
            yield frame

    async def recv(self) -> str | bytes:
        if self._frames:
            return self._frames.pop(0)
        import websockets

        raise websockets.ConnectionClosedOK(None, None)


@pytest.mark.asyncio
async def test_grok_error_event_raises() -> None:
    session = _grok()
    session._ws = _FakeWS(['{"type": "error", "message": "quota"}'])  # pyright: ignore[reportPrivateUsage, reportAttributeAccessIssue]
    await session._receive_loop()  # pyright: ignore[reportPrivateUsage]
    with pytest.raises(TTSProviderError):
        await _collect(session)


@pytest.mark.asyncio
async def test_grok_send_failure_raises() -> None:
    session = _grok()
    session._ws = _FakeWS([], fail_send=True)  # pyright: ignore[reportPrivateUsage, reportAttributeAccessIssue]
    await session.send("hello")
    with pytest.raises(TTSProviderError):
        await asyncio.wait_for(_collect(session), 1)


@pytest.mark.asyncio
async def test_moshi_error_frame_raises() -> None:
    session = MoshiTTSProvider(paced=False)
    session.websocket = _FakeWS(  # type: ignore[assignment]
        [msgpack.packb({"type": "Error", "message": "boom"})]
    )
    with pytest.raises(TTSProviderError):
        await _collect(session)
