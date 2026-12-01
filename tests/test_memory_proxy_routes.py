import inspect
import logging
from typing import Any, cast

import pytest
from fastapi import Request

from bawthub import main_websocket as ws

BLOCKING_PROXY_ROUTES = [
    "get_memory_history",
    "clear_memory_history",
    "delete_history_message",
    "list_profiles",
    "get_profile",
    "restore_messages",
    "preview_recent_messages",
    "get_memory_stats",
    "list_memories",
    "delete_memory",
]


def test_blocking_proxy_routes_run_in_threadpool():
    # FastAPI runs plain `def` routes in a threadpool; async ones would block
    # the event loop on requests.* calls.
    for name in BLOCKING_PROXY_ROUTES:
        assert not inspect.iscoroutinefunction(getattr(ws, name)), name


def test_forget_offloads_blocking_request():
    source = inspect.getsource(ws.forget_messages)
    assert "asyncio.to_thread" in source


def test_ignoring_message_log_has_format_placeholder():
    source = inspect.getsource(ws)
    assert 'logger.info("Ignoring message:", ' not in source
    record = logging.LogRecord(
        "x", logging.INFO, "f", 1, "Ignoring message: %s", ("m",), None
    )
    assert record.getMessage() == "Ignoring message: m"


# TASK-2279: history/memory mutations carry the service bearer and the user.
class _Resp:
    status_code = 200

    def json(self):
        return {}


def _capture(
    monkeypatch: pytest.MonkeyPatch, token: str = "t" * 40
) -> list[tuple[Any, ...]]:
    calls: list[tuple[Any, ...]] = []

    def fake(method: str) -> Any:
        def call(url: str, **kw: Any) -> "_Resp":
            calls.append((method, url, kw.get("params"), kw.get("headers")))
            return _Resp()

        return call

    monkeypatch.setattr(ws.requests, "delete", fake("DELETE"))
    monkeypatch.setattr(ws.requests, "post", fake("POST"))
    monkeypatch.setenv("BAWTHUB_SERVICE_TOKEN", token)
    monkeypatch.delenv("BAWTHUB_SERVICE_TOKEN_FILE", raising=False)
    return calls


class _Req:
    async def json(self):
        return {"count": 2}


def test_mutations_forward_bearer_and_user(monkeypatch: pytest.MonkeyPatch) -> None:
    import asyncio

    calls = _capture(monkeypatch)
    ws.clear_memory_history(bot_id="b", user_id="alice")
    ws.delete_history_message("m1", bot_id="b", user_id="alice")
    ws.restore_messages(bot_id="b", user_id="alice")
    ws.delete_memory("mem1", bot_id="b", user_id="alice")
    asyncio.run(ws.forget_messages(cast(Request, _Req()), bot_id="b", user_id="alice"))
    assert [c[1].split("/v1/", 1)[1] for c in calls] == [
        "history",
        "history/m1",
        "memory/restore",
        "memory/mem1",
        "memory/forget",
    ]
    for _, _, params, headers in calls:
        assert params == {"bot_id": "b", "user_id": "alice"}
        assert headers == {"Authorization": "Bearer " + "t" * 40}


def test_mutations_without_token_send_no_header(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    calls = _capture(monkeypatch, token="")
    ws.delete_memory("mem1", bot_id="b")
    assert calls[0][2:] == ({"bot_id": "b"}, {})


def test_unusable_token_is_not_raised(monkeypatch: pytest.MonkeyPatch) -> None:
    calls = _capture(monkeypatch, token="short")
    ws.restore_messages(user_id="alice")
    assert calls[0][2:] == ({"user_id": "alice"}, {})
