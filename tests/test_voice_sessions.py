"""Voice admission tests: active sockets and Moshi work veto a park."""

import asyncio
import inspect
from contextlib import asynccontextmanager

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from bawthub import main_websocket as ws
from bawthub import voice_sessions as sessions_module
from bawthub.stt.speech_to_text import SpeechToText
from bawthub.tts.moshi_provider import MoshiTTSProvider
from bawthub.voice_sessions import (
    AdmissionDenied,
    VoiceSessions,
    park_voice,
    unpark_voice,
    voice_sessions,
)


class InspectableMoshiTTSProvider(MoshiTTSProvider):
    async def probe_availability(self) -> bool:
        return await self._probe_availability()


class InspectableSpeechToText(SpeechToText):
    def release_gpu_work(self) -> None:
        self._release_gpu_work()


def _socket_task() -> asyncio.Task[None]:
    """Use a real, completed task: the registry only retains its identity."""
    loop = asyncio.get_event_loop()
    task = loop.create_task(asyncio.sleep(0))
    loop.run_until_complete(task)
    return task


def test_control_routes_share_the_websocket_event_loop():
    assert inspect.iscoroutinefunction(park_voice)
    assert inspect.iscoroutinefunction(unpark_voice)


def test_park_never_interrupts_an_active_call():
    registry = VoiceSessions()
    connection = registry.connect(_socket_task())
    registry.admit(connection, "bot", "operator")
    with pytest.raises(ValueError, match="Active voice"):
        registry.park()
    assert registry.status()["active_count"] == 1
    assert not registry.status()["parked"]
    registry.disconnect(connection)
    lease = registry.park()
    with pytest.raises(AdmissionDenied):
        registry.connect(_socket_task())
    with pytest.raises(ValueError):
        registry.unpark("0" * 32)
    registry.unpark(lease)
    assert not registry.status()["parked"]


def test_moshi_speech_blocks_park_even_without_realtime_socket():
    registry = VoiceSessions()
    work_id = registry.begin_gpu_work()
    assert registry.status()["active_gpu_work"] == 1
    with pytest.raises(ValueError, match="GPU speech"):
        registry.park()
    registry.end_gpu_work(work_id)
    lease = registry.park()
    with pytest.raises(AdmissionDenied):
        registry.begin_gpu_work()
    registry.unpark(lease)
    assert registry.status()["active_gpu_work"] == 0


def test_direct_moshi_start_and_probe_refuse_parked_voice(
    monkeypatch: pytest.MonkeyPatch,
):
    import bawthub.tts.moshi_provider as provider_module

    async def no_connect(*args: object, **kwargs: object):
        raise AssertionError("Parked voice must never connect to Moshi")

    monkeypatch.setattr(provider_module.websockets, "connect", no_connect)
    lease = voice_sessions.park()
    try:
        provider = InspectableMoshiTTSProvider()
        with pytest.raises(AdmissionDenied):
            asyncio.run(provider.start_up())
        assert asyncio.run(provider.probe_availability()) is False
        assert voice_sessions.status()["active_gpu_work"] == 0
    finally:
        voice_sessions.unpark(lease)


def test_direct_stt_start_refuses_parked_voice(monkeypatch: pytest.MonkeyPatch):
    import bawthub.stt.speech_to_text as stt_module

    async def no_connect(*args: object, **kwargs: object):
        raise AssertionError("Parked voice must never connect to STT")

    monkeypatch.setattr(stt_module.websockets, "connect", no_connect)
    lease = voice_sessions.park()
    try:
        with pytest.raises(AdmissionDenied):
            asyncio.run(SpeechToText().start_up())
        assert voice_sessions.status()["active_gpu_work"] == 0
    finally:
        voice_sessions.unpark(lease)


@pytest.mark.parametrize("provider,claims", [("moshi", 1), ("vosk", 0), ("whisper", 1)])
def test_stt_failed_start_releases_gpu_claim(
    monkeypatch: pytest.MonkeyPatch, provider: str, claims: int
):
    import bawthub.stt.speech_to_text as stt_module

    async def failed_connect(*args: object, **kwargs: object):
        assert voice_sessions.status()["active_gpu_work"] == claims
        raise OSError("STT unavailable")

    monkeypatch.setattr(stt_module, "STT_PROVIDER", provider)
    monkeypatch.setattr(stt_module.websockets, "connect", failed_connect)
    with pytest.raises(OSError, match="STT unavailable"):
        asyncio.run(SpeechToText().start_up())
    assert voice_sessions.status()["active_gpu_work"] == 0


@pytest.mark.parametrize("provider,claims", [("moshi", 1), ("vosk", 0), ("whisper", 1)])
def test_stt_shutdown_releases_claim_after_successful_connection(
    monkeypatch: pytest.MonkeyPatch, provider: str, claims: int
):
    import msgpack

    import bawthub.stt.speech_to_text as stt_module

    class Socket:
        async def recv(self):
            return msgpack.packb({"type": "Ready"})

        async def close(self):
            pass

    async def connect(*args: object, **kwargs: object):
        return Socket()

    monkeypatch.setattr(stt_module, "STT_PROVIDER", provider)
    monkeypatch.setattr(stt_module.websockets, "connect", connect)

    async def exercise():
        stt = SpeechToText()
        await stt.start_up()
        assert voice_sessions.status()["active_gpu_work"] == claims
        with pytest.raises(RuntimeError, match="already active"):
            await stt.start_up()
        assert voice_sessions.status()["active_gpu_work"] == claims
        if claims:
            with pytest.raises(ValueError, match="GPU speech"):
                voice_sessions.park()
        stt.shutdown_complete.set()
        await stt.shutdown()
        assert voice_sessions.status()["active_gpu_work"] == 0

    asyncio.run(exercise())


def test_stt_shutdown_without_iteration_releases_claim(
    monkeypatch: pytest.MonkeyPatch,
):
    """Client disconnect during connect cancels the words task before __aiter__
    starts; shutdown must not wait forever on shutdown_complete."""
    import msgpack

    import bawthub.stt.speech_to_text as stt_module

    class Socket:
        async def recv(self):
            return msgpack.packb({"type": "Ready"})

        async def close(self):
            pass

    async def connect(*args: object, **kwargs: object):
        return Socket()

    monkeypatch.setattr(stt_module.websockets, "connect", connect)

    async def exercise():
        stt = SpeechToText()
        await stt.start_up()
        await asyncio.wait_for(stt.shutdown(), timeout=1)
        assert voice_sessions.status()["active_gpu_work"] == 0

    asyncio.run(exercise())


def test_stt_iterator_end_retains_claim_until_socket_closes(
    monkeypatch: pytest.MonkeyPatch,
):
    import msgpack

    import bawthub.stt.speech_to_text as stt_module

    class Socket:
        async def recv(self):
            return msgpack.packb({"type": "Ready"})

        async def close(self):
            pass

        def __aiter__(self):
            return self

        async def __anext__(self):
            raise StopAsyncIteration

    async def connect(*args: object, **kwargs: object):
        return Socket()

    monkeypatch.setattr(stt_module.websockets, "connect", connect)

    async def exercise():
        stt = SpeechToText()
        await stt.start_up()
        assert [item async for item in stt] == []
        assert stt.shutdown_complete.is_set()
        assert voice_sessions.status()["active_gpu_work"] == 1
        with pytest.raises(ValueError, match="GPU speech"):
            voice_sessions.park()
        await stt.shutdown()
        assert voice_sessions.status()["active_gpu_work"] == 0

    asyncio.run(exercise())


def test_stt_failed_start_and_failed_close_keeps_gpu_claim(
    monkeypatch: pytest.MonkeyPatch,
):
    import bawthub.stt.speech_to_text as stt_module

    class Socket:
        async def recv(self):
            raise OSError("startup failed")

        async def close(self):
            raise OSError("close failed")

    async def connect(*args: object, **kwargs: object):
        return Socket()

    monkeypatch.setattr(stt_module.websockets, "connect", connect)

    async def exercise():
        stt = InspectableSpeechToText()
        with pytest.raises(OSError, match="close failed"):
            await stt.start_up()
        assert voice_sessions.status()["active_gpu_work"] == 1
        with pytest.raises(ValueError, match="GPU speech"):
            voice_sessions.park()
        stt.release_gpu_work()

    asyncio.run(exercise())


def test_stt_failed_close_keeps_gpu_claim(monkeypatch: pytest.MonkeyPatch):
    import msgpack

    import bawthub.stt.speech_to_text as stt_module

    class Socket:
        async def recv(self):
            return msgpack.packb({"type": "Ready"})

        async def close(self):
            raise OSError("close outcome uncertain")

    async def connect(*args: object, **kwargs: object):
        return Socket()

    monkeypatch.setattr(stt_module.websockets, "connect", connect)

    async def exercise():
        stt = InspectableSpeechToText()
        await stt.start_up()
        with pytest.raises(OSError, match="outcome uncertain"):
            await stt.shutdown()
        assert voice_sessions.status()["active_gpu_work"] == 1
        with pytest.raises(ValueError, match="GPU speech"):
            voice_sessions.park()
        # Test cleanup does not imply the real socket was closed.
        stt.release_gpu_work()

    asyncio.run(exercise())


def test_unidentified_socket_blocks_park():
    registry = VoiceSessions()
    connection = registry.connect(_socket_task())
    assert registry.status()["active_count"] == 1
    with pytest.raises(ValueError, match="Active voice"):
        registry.park()
    registry.disconnect(connection)


def test_internal_routes_trust_network_and_preserve_atomic_admission(
    monkeypatch: pytest.MonkeyPatch,
):
    registry = VoiceSessions()
    monkeypatch.setattr(sessions_module, "voice_sessions", registry)

    @asynccontextmanager
    async def isolated_lifespan(_app: FastAPI):
        # Keep the test client's single event loop without starting the real
        # catalog, configuration render or GPU reconciliation.
        yield

    monkeypatch.setattr(ws.app.router, "lifespan_context", isolated_lifespan)
    with TestClient(ws.app) as client:
        # No bearer or separately configured secret on trusted internal routes.
        status = client.get("/v1/internal/voice/sessions")
        assert status.status_code == 200
        assert not status.json()["parked"]
        connection = registry.connect(_socket_task())
        assert client.post("/v1/internal/voice/park").status_code == 409
        registry.disconnect(connection)
        work = registry.begin_gpu_work()
        assert client.post("/v1/internal/voice/park").status_code == 409
        registry.end_gpu_work(work)
        response = client.post("/v1/internal/voice/park")
        assert response.status_code == 200
        lease = response.json()["lease_id"]
        assert client.get("/v1/internal/voice/sessions").json()["parked"]
        assert client.post("/v1/internal/voice/park").status_code == 409
        assert (
            client.post(
                "/v1/internal/voice/unpark", json={"lease_id": "0" * 32}
            ).status_code
            == 409
        )
        assert (
            client.post(
                "/v1/internal/voice/unpark", json={"lease_id": lease}
            ).status_code
            == 200
        )
        assert not client.get("/v1/internal/voice/sessions").json()["parked"]
