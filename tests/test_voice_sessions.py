"""Voice admission tests: active sockets and Moshi work veto a park."""

import asyncio
import inspect
from contextlib import asynccontextmanager
from typing import Any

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

        async def send(self, data: bytes):
            pass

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

        async def send(self, data: bytes):
            pass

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

        async def send(self, data: bytes):
            pass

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

        async def send(self, data: bytes):
            pass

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

        bot = "/v1/internal/voice/bots/some-bot"
        held = client.post(f"{bot}/hold-calls")
        assert held.status_code == 200 and held.json()["seconds"] > 0
        released = client.post(f"{bot}/release-calls", json={"renamed_to": None})
        assert released.status_code == 200
        connection = registry.connect(_socket_task())
        registry.admit(connection, "some-bot", "sample-user")
        assert client.post(f"{bot}/hold-calls").status_code == 409


@pytest.mark.asyncio
async def test_deleting_a_bot_ends_only_its_calls():
    """TASK-3317: a call on a deleted bot ends with a reason; others stay open."""
    registry = VoiceSessions()
    task = asyncio.current_task()
    assert task is not None
    gone = registry.connect(task)
    other = registry.connect(task)
    registry.admit(gone, "gone-bot", "sample-user")
    registry.admit(other, "kept-bot", "sample-user")

    waiter = asyncio.create_task(registry.wait_ended(gone))
    survivor = asyncio.create_task(registry.wait_ended(other))
    await asyncio.sleep(0)
    assert registry.end_calls_for_bot("gone-bot") == 1
    assert "deleted" in await waiter
    await asyncio.sleep(0)
    assert not survivor.done()
    survivor.cancel()
    # Already ended: a repeat doesn't count it again.
    assert registry.end_calls_for_bot("gone-bot") == 0


@pytest.mark.asyncio
async def test_ended_call_closes_socket_with_its_reason(
    monkeypatch: pytest.MonkeyPatch,
):
    from unittest.mock import AsyncMock

    registry = VoiceSessions()
    monkeypatch.setattr(ws, "voice_sessions", registry)
    task = asyncio.current_task()
    assert task is not None
    connection = registry.connect(task)
    registry.admit(connection, "gone-bot", "sample-user")
    socket = AsyncMock()
    close_when_ended = vars(ws)["_close_when_ended"]
    closer = asyncio.create_task(close_when_ended(socket, connection))
    await asyncio.sleep(0)
    socket.close.assert_not_awaited()
    registry.end_calls_for_bot("gone-bot")
    await closer
    socket.send_text.assert_not_awaited()
    socket.close.assert_awaited_once()
    assert socket.close.await_args.kwargs["code"] == 1000
    assert (
        socket.close.await_args.kwargs["reason"] == sessions_module.BOT_DELETED_REASON
    )


def test_end_calls_route(monkeypatch: pytest.MonkeyPatch):
    registry = VoiceSessions()
    monkeypatch.setattr(sessions_module, "voice_sessions", registry)
    app = FastAPI()
    app.include_router(sessions_module.router)
    with TestClient(app) as client:
        assert client.post("/v1/internal/voice/bots/Gone-Bot/end-calls").json() == {
            "ended": 0
        }


def test_a_bot_made_private_ends_only_non_admin_calls(monkeypatch: pytest.MonkeyPatch):
    """TASK-4325: to a non-admin the bot no longer exists; an admin talks on."""
    registry = VoiceSessions()
    monkeypatch.setattr(sessions_module, "voice_sessions", registry)
    ended = {}
    for caller, bot, limited in (
        ("member", "Sample-Bot", True),
        ("admin", "sample-bot", False),
        ("elsewhere", "other-bot", True),
    ):
        ended[caller] = registry.connect(object())  # type: ignore[arg-type]
        registry.admit(ended[caller], bot, caller, open_bots_only=limited)
    app = FastAPI()
    app.include_router(sessions_module.router)
    path = "/v1/internal/voice/bots/sample-bot/end-calls"
    with TestClient(app) as client:
        assert client.post(f"{path}?now_private=true").json() == {"ended": 1}
        assert client.post(f"{path}?now_private=true").json() == {"ended": 0}
        # Deleting it still ends the admin's.
        assert client.post(path).json() == {"ended": 1}


def test_mixed_case_call_ends_on_canonical_delete():
    """A call admitted as 'Gone' ends when llm-bawt deletes 'gone'."""
    registry = VoiceSessions()
    task = asyncio.get_event_loop().create_future()  # any object; never awaited
    connection = registry.connect(task)  # type: ignore[arg-type]
    registry.admit(connection, "Gone", "sample-user")
    assert registry.end_calls_for_bot("gone") == 1


def _session_socket(bot_id: str, then: list[object]) -> Any:
    import json
    from types import SimpleNamespace
    from unittest.mock import AsyncMock

    from fastapi import WebSocketDisconnect

    update = {
        "type": "session.update",
        "session": {
            "bot_id": bot_id,
            "user_id": "sample-user",
            "voice": "unmute",
        },
    }
    return SimpleNamespace(
        headers={},
        close=AsyncMock(),
        receive_text=AsyncMock(
            side_effect=[json.dumps(update), *then, WebSocketDisconnect()]
        ),
    )


def _handler() -> Any:
    from types import SimpleNamespace
    from unittest.mock import AsyncMock

    return SimpleNamespace(
        update_session=AsyncMock(),
        sync_front=AsyncMock(),
        tts_mode=False,
        tts_voice="unmute",
    )


@pytest.mark.asyncio
async def test_call_on_a_deleted_bot_is_refused_at_admission(
    monkeypatch: pytest.MonkeyPatch,
):
    """Deleted before the first session.update: no end-calls could reach it."""
    from bawthub.exceptions import WebSocketClosedError

    registry = VoiceSessions()
    monkeypatch.setattr(ws, "voice_sessions", registry)
    asked = []

    async def missing(bot_id: str) -> None:
        asked.append(bot_id)

    monkeypatch.setattr(ws, "call_bot_profile", missing)
    task = asyncio.current_task()
    assert task is not None
    connection = registry.connect(task)
    socket = _session_socket("gone", [])
    handler = _handler()
    with pytest.raises(WebSocketClosedError):  # stops the sibling loops too
        await ws.receive_loop(socket, handler, asyncio.Queue(), connection)
    assert asked == ["gone"]
    socket.close.assert_awaited_once()
    assert socket.close.await_args.kwargs["code"] == 1008
    assert socket.close.await_args.kwargs["reason"] == sessions_module.BOT_GONE_REASON
    handler.update_session.assert_not_awaited()


@pytest.mark.asyncio
async def test_delete_during_the_admission_check_still_ends_the_call(
    monkeypatch: pytest.MonkeyPatch,
):
    """The call is registered before the check, so a racing delete reaches it."""
    from bawthub.exceptions import WebSocketClosedError

    registry = VoiceSessions()
    monkeypatch.setattr(ws, "voice_sessions", registry)

    async def deleted_meanwhile(_bot_id: str) -> dict[str, str]:
        assert registry.end_calls_for_bot("gone") == 1
        return {}  # the check read the row just before the delete

    monkeypatch.setattr(ws, "call_bot_profile", deleted_meanwhile)
    task = asyncio.current_task()
    assert task is not None
    connection = registry.connect(task)
    ended = asyncio.create_task(registry.wait_ended(connection))
    with pytest.raises(WebSocketClosedError):
        await ws.receive_loop(
            _session_socket("Gone", []), _handler(), asyncio.Queue(), connection
        )
    assert await asyncio.wait_for(ended, 1) == sessions_module.BOT_DELETED_REASON


@pytest.mark.asyncio
async def test_existence_is_checked_once_per_bot_not_per_update(
    monkeypatch: pytest.MonkeyPatch,
):
    import json

    from bawthub.exceptions import WebSocketClosedError

    registry = VoiceSessions()
    monkeypatch.setattr(ws, "voice_sessions", registry)
    asked = []

    async def known(bot_id: str) -> dict[str, str]:
        asked.append(bot_id)
        return {}

    monkeypatch.setattr(ws, "call_bot_profile", known)
    task = asyncio.current_task()
    assert task is not None
    connection = registry.connect(task)
    partial = json.dumps({"type": "session.update", "session": {"voice": "unmute"}})
    with pytest.raises(WebSocketClosedError):
        await ws.receive_loop(
            _session_socket("kept", [partial]), _handler(), asyncio.Queue(), connection
        )
    assert asked == ["kept"]


@pytest.mark.asyncio
async def test_calls_wait_while_a_bots_id_changes_and_go_on_under_the_new_one():
    """TASK-4564: no call can start on an ID that is being retired."""
    registry = VoiceSessions()
    task = asyncio.current_task()
    assert task is not None
    open_call = registry.connect(task)
    registry.admit(open_call, "Old-Name", "sample-user")
    with pytest.raises(ValueError):
        registry.hold_calls("old-name")
    registry.disconnect(open_call)

    registry.hold_calls("old-name")
    waiting = asyncio.create_task(registry.settled_bot("Old-Name"))
    await asyncio.sleep(0)
    assert not waiting.done()
    assert await registry.settled_bot("other-bot") == "other-bot"
    registry.release_calls("old-name", "new-name")
    assert await waiting == "new-name"


@pytest.mark.asyncio
async def test_calls_go_on_by_themselves_when_the_id_change_never_ends(
    monkeypatch: pytest.MonkeyPatch,
):
    monkeypatch.setattr(sessions_module, "RENAME_HOLD_SEC", 0.01)
    registry = VoiceSessions()
    registry.hold_calls("old-name")
    assert await asyncio.wait_for(registry.settled_bot("old-name"), 1) == "old-name"


@pytest.mark.asyncio
async def test_a_call_to_a_renamed_bots_old_id_runs_under_its_new_one(
    monkeypatch: pytest.MonkeyPatch,
):
    """TASK-4564: everything the call sends and checks names the bot as it is now."""
    from bawthub.exceptions import WebSocketClosedError

    registry = VoiceSessions()
    monkeypatch.setattr(ws, "voice_sessions", registry)

    async def renamed(_bot_id: str) -> dict[str, object]:
        return {"slug": "new-name", "tags": []}

    monkeypatch.setattr(ws, "call_bot_profile", renamed)
    task = asyncio.current_task()
    assert task is not None
    connection = registry.connect(task)
    handler = _handler()

    async def updated(session: Any) -> None:
        assert registry.bot_of(connection) == "new-name"
        assert session.bot_id == "new-name"

    handler.update_session.side_effect = updated
    with pytest.raises(WebSocketClosedError):
        await ws.receive_loop(
            _session_socket("old-name", []), handler, asyncio.Queue(), connection
        )
    handler.update_session.assert_awaited_once()


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("caller", "profile", "refused"),
    [
        ("sample-user", {"tags": ["private"]}, True),
        ("sample-user", {"tags": [], "include_in_global_search": False}, True),
        ("sample-user", {}, True),
        ("sample-user", {"tags": ["coder"]}, False),
        ("", {"tags": ["private"]}, False),
    ],
)
async def test_only_an_admin_can_call_a_private_bot(
    monkeypatch: pytest.MonkeyPatch,
    caller: str,
    profile: dict[str, object],
    refused: bool,
):
    """To anyone else it reads as deleted. The proxy names only non-admin callers."""
    from bawthub.exceptions import WebSocketClosedError

    registry = VoiceSessions()
    monkeypatch.setattr(ws, "voice_sessions", registry)

    async def found(_bot_id: str) -> dict[str, object]:
        return profile

    monkeypatch.setattr(ws, "call_bot_profile", found)
    task = asyncio.current_task()
    assert task is not None
    socket = _session_socket("sample-bot", [])
    socket.headers = {ws.VOICE_USER_HEADER: caller} if caller else {}
    handler = _handler()
    with pytest.raises(WebSocketClosedError):
        await ws.receive_loop(socket, handler, asyncio.Queue(), registry.connect(task))
    if refused:
        reason = socket.close.await_args.kwargs["reason"]
        assert reason == sessions_module.BOT_GONE_REASON
        handler.update_session.assert_not_awaited()
    else:
        handler.update_session.assert_awaited_once()
        # Turning private mid-call ends it for anyone but an admin.
        ended = registry.end_calls_for_bot("sample-bot", now_private=True)
        assert ended == (1 if caller else 0)


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("last", "patience", "reason"),
    [
        ({"tags": ["private"]}, 60, sessions_module.BOT_GONE_REASON),
        (None, 60, sessions_module.BOT_GONE_REASON),
        ({}, 0.05, sessions_module.BOT_UNKNOWN_REASON),
    ],
)
@pytest.mark.parametrize("admin", [False, True])
async def test_a_call_ends_even_if_the_private_signal_never_arrives(
    monkeypatch: pytest.MonkeyPatch,
    last: dict[str, object] | None,
    patience: float,
    reason: str,
    admin: bool,
):
    """One unanswered check changes nothing; no answer for long ends it too."""
    answers: list[dict[str, object] | None] = [{"tags": []}, {}, {"tags": []}, last]
    asked: list[str] = []

    async def profile(bot_id: str) -> dict[str, object] | None:
        asked.append(bot_id)
        return answers[min(len(asked), len(answers)) - 1]

    registry = VoiceSessions()
    monkeypatch.setattr(sessions_module, "call_bot_profile", profile)
    monkeypatch.setattr(sessions_module, "BOT_CHECK_SEC", 0.001)
    monkeypatch.setattr(sessions_module, "BOT_UNKNOWN_SEC", patience)
    task = asyncio.current_task()
    assert task is not None
    connection = registry.connect(task)
    registry.admit(connection, "a", "sample-user", open_bots_only=not admin)
    watching = asyncio.create_task(registry.watch_bot(connection))
    try:
        if admin:
            await asyncio.sleep(0.1)
            assert not asked and registry.calls_with("sample-user", "a")
        else:
            assert await asyncio.wait_for(registry.wait_ended(connection), 2) == reason
            assert len(asked) >= 4
    finally:
        watching.cancel()
