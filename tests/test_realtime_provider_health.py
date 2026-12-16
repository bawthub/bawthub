"""Moshi telemetry is not a universal prerequisite for CPU/cloud speech."""

import asyncio
import json
from collections.abc import Awaitable, Callable
from types import SimpleNamespace
from typing import cast
from unittest.mock import AsyncMock

import pytest
from fastapi import WebSocket

from bawthub import main_websocket as ws
from bawthub import openai_realtime_api_events as ora
from bawthub.llm.chatbot import Chatbot
from bawthub.tts.base_provider import TTSProviderError


@pytest.mark.parametrize(
    "tts,stt,llm,ready",
    [
        (False, True, True, True),
        (True, True, True, True),
        (False, False, True, False),
        (True, False, True, False),
        (False, True, False, False),
    ],
)
def test_realtime_readiness_preserves_raw_health(
    tts: bool, stt: bool, llm: bool, ready: bool
):
    health = ws.HealthStatus(tts_up=tts, stt_up=stt, llm_up=llm)
    assert health.realtime_ready is ready
    assert health.ok is (tts and stt and llm)
    assert health.model_dump()["tts_up"] is tts
    assert health.model_dump()["realtime_ready"] is ready


@pytest.mark.asyncio
@pytest.mark.parametrize("stt,admitted", [(True, True), (False, False)])
async def test_realtime_route_not_gated_by_moshi_tts(
    monkeypatch: pytest.MonkeyPatch, stt: bool, admitted: bool
):
    health = ws.HealthStatus(tts_up=False, stt_up=stt, llm_up=True)
    monkeypatch.setattr(ws, "get_health", AsyncMock(return_value=health))
    receive = AsyncMock()
    monkeypatch.setattr(ws, "receive_loop", receive)
    monkeypatch.setattr(ws, "emit_loop", AsyncMock())
    monkeypatch.setattr(ws, "debug_running_tasks", AsyncMock())
    handler = SimpleNamespace(
        quest_manager=SimpleNamespace(wait=AsyncMock()), cleanup=AsyncMock()
    )
    socket = SimpleNamespace(close=AsyncMock())
    run_route = cast(
        Callable[[WebSocket, ws.BawtHubHandler, str], Awaitable[None]],
        vars(ws)["_run_route"],
    )
    await run_route(
        cast(WebSocket, socket), cast(ws.BawtHubHandler, handler), "test-connection"
    )
    assert receive.await_count == int(admitted)
    assert socket.close.await_count == int(not admitted)


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "voice_update,enabled,cancelled,voice",
    [
        ({"voice": "pocket:new"}, None, True, "pocket:new"),
        ({"voice": "pocket:old"}, None, False, "pocket:old"),
        ({"voice": None}, None, True, None),
        ({}, None, False, "pocket:old"),
        ({}, False, True, "pocket:old"),
    ],
)
async def test_voice_change_or_disable_uses_existing_barge_in(
    voice_update: dict[str, str | None],
    enabled: bool | None,
    cancelled: bool,
    voice: str | None,
):
    from bawthub.openai_realtime_api_events import SessionConfig

    handler = ws.BawtHubHandler.__new__(ws.BawtHubHandler)
    handler.tts_voice = "pocket:old"
    handler.tts_mode = True
    handler.user_id = None
    handler.bot_id = None
    handler.session_id = None
    handler.chatbot = cast(
        Chatbot, SimpleNamespace(conversation_state=lambda: "bot_speaking")
    )
    handler.recorder = None
    handler.interrupt_bot = AsyncMock()
    session = SessionConfig.model_validate(
        {"allow_recording": False, "tts_mode": enabled, **voice_update}
    )
    await handler.update_session(session)
    assert handler.interrupt_bot.await_count == int(cancelled)
    assert handler.tts_voice == voice


@pytest.mark.asyncio
async def test_selected_unavailable_clone_reports_text_only_warning(
    monkeypatch: pytest.MonkeyPatch,
):
    from fastapi import WebSocketDisconnect

    from bawthub.exceptions import WebSocketClosedError
    from bawthub.voice_sessions import VoiceSessions

    sessions = VoiceSessions()
    current_task = asyncio.current_task()
    assert current_task is not None
    connection = sessions.connect(current_task)
    monkeypatch.setattr(ws, "voice_sessions", sessions)
    registry = SimpleNamespace(
        select_template=AsyncMock(return_value=None), realtime_voice_id=lambda v: v
    )
    monkeypatch.setattr(ws, "get_registry", lambda: registry)
    socket = SimpleNamespace(
        headers={},
        receive_text=AsyncMock(
            side_effect=[
                json.dumps(
                    {
                        "type": "session.update",
                        "session": {
                            "allow_recording": False,
                            "bot_id": "test",
                            "user_id": "operator",
                            "voice": "pocket:missing",
                        },
                    }
                ),
                WebSocketDisconnect(),
            ]
        ),
    )
    handler = SimpleNamespace(
        update_session=AsyncMock(),
        tts_mode=True,
        tts_voice="pocket:missing",
        recorder=None,
    )
    queue: asyncio.Queue[ora.ServerEvent] = asyncio.Queue()
    with pytest.raises(WebSocketClosedError):
        await ws.receive_loop(
            cast(WebSocket, socket), cast(ws.BawtHubHandler, handler), queue, connection
        )
    assert (await queue.get()).type == "session.updated"
    warning = await queue.get()
    assert isinstance(warning, ora.Error)
    assert warning.error.type == "warning"
    assert "text-only" in warning.error.message
    registry.select_template.assert_awaited_once_with("pocket:missing")


@pytest.mark.asyncio
@pytest.mark.parametrize("extra", [[], [RuntimeError("private cleanup failure")]])
async def test_tts_error_reports_actionable_failure_and_closes_once(
    extra: list[RuntimeError],
):
    socket = SimpleNamespace(send_text=AsyncMock(), close=AsyncMock())
    error = TTSProviderError(
        "Pocket speech generation failed. Reconnect or select another voice."
    )
    report_exception = cast(
        Callable[[WebSocket, Exception], Awaitable[None]],
        vars(ws)["_report_websocket_exception"],
    )
    await report_exception(
        cast(WebSocket, socket),
        ExceptionGroup("workers", [ExceptionGroup("tts", [error]), *extra]),
    )
    payload = json.loads(socket.send_text.await_args.args[0])
    assert payload["error"]["message"] == str(error)
    socket.close.assert_awaited_once()


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("query", "expected"), [({}, False), ({"refresh": True}, True)]
)
async def test_status_page_probes_only_on_request(
    monkeypatch: pytest.MonkeyPatch, query: dict[str, bool], expected: bool
):
    registry = SimpleNamespace(
        describe_all=AsyncMock(return_value=[]),
        list_all_voices=lambda only_available: [],
        default_provider_name="moshi",
    )
    monkeypatch.setattr(ws, "get_registry", lambda: registry)
    html = await ws.tts_status_page(**query)
    registry.describe_all.assert_awaited_once_with(refresh_health=expected)
    assert "azure-tts branch" not in html
    assert 'url=?refresh=false"' in html


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "header,claimed,closed,admitted_as",
    [
        ("alice", "bob", True, None),  # another user: refused
        ("alice", None, False, "alice"),  # missing: filled from the pin
        ("alice", "alice", False, "alice"),
        (None, "bob", False, "bob"),  # unpinned (admin/service): unchanged
    ],
)
async def test_realtime_session_user_pinned_by_proxy_header(
    monkeypatch: pytest.MonkeyPatch,
    header: str | None,
    claimed: str,
    closed: bool,
    admitted_as: str | None,
) -> None:
    """TASK-2373: a signed-in non-admin realtime caller speaks only as itself."""
    from fastapi import WebSocketDisconnect

    from bawthub.exceptions import WebSocketClosedError
    from bawthub.voice_sessions import VoiceSessions

    sessions = VoiceSessions()
    current_task = asyncio.current_task()
    assert current_task is not None
    connection = sessions.connect(current_task)
    monkeypatch.setattr(ws, "voice_sessions", sessions)
    session = {"allow_recording": False, "bot_id": "test", "voice": "unmute"}
    if claimed:
        session["user_id"] = claimed
    socket = SimpleNamespace(
        headers={ws.VOICE_USER_HEADER: header} if header else {},
        close=AsyncMock(),
        receive_text=AsyncMock(
            side_effect=[
                json.dumps({"type": "session.update", "session": session}),
                WebSocketDisconnect(),
            ]
        ),
    )
    handler = SimpleNamespace(
        update_session=AsyncMock(), tts_mode=True, tts_voice="unmute", recorder=None
    )
    queue: asyncio.Queue[ora.ServerEvent] = asyncio.Queue()
    if closed:
        # TASK-3317: a refusal raises so the route's sibling loops stop too.
        with pytest.raises(WebSocketClosedError):
            await ws.receive_loop(
                cast(WebSocket, socket),
                cast(ws.BawtHubHandler, handler),
                queue,
                connection,
            )
        socket.close.assert_awaited_once()
        assert not sessions.is_admitted(connection)
        handler.update_session.assert_not_awaited()
        return
    with pytest.raises(WebSocketClosedError):
        await ws.receive_loop(
            cast(WebSocket, socket), cast(ws.BawtHubHandler, handler), queue, connection
        )
    socket.close.assert_not_awaited()
    assert handler.update_session.await_args.args[0].user_id == admitted_as
