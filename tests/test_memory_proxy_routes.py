import asyncio
import inspect
import json
import logging
from typing import Any, cast

import httpx
import pytest
from fastapi import HTTPException, Request

from bawthub import main_websocket as ws

_REAL_CLIENT = httpx.AsyncClient


def test_ignoring_message_log_has_format_placeholder():
    source = inspect.getsource(ws)
    assert 'logger.info("Ignoring message:", ' not in source
    record = logging.LogRecord(
        "x", logging.INFO, "f", 1, "Ignoring message: %s", ("m",), None
    )
    assert record.getMessage() == "Ignoring message: m"


def _serve(
    monkeypatch: pytest.MonkeyPatch, answer: Any = None, token: str = "t" * 40
) -> list[httpx.Request]:
    calls: list[httpx.Request] = []

    def handler(request: httpx.Request) -> httpx.Response:
        calls.append(request)
        return answer(request) if answer else httpx.Response(200, json={})

    monkeypatch.setattr(
        httpx,
        "AsyncClient",
        lambda **kw: _REAL_CLIENT(transport=httpx.MockTransport(handler), **kw),
    )
    monkeypatch.setenv("BAWTHUB_SERVICE_TOKEN", token)
    monkeypatch.delenv("BAWTHUB_SERVICE_TOKEN_FILE", raising=False)
    return calls


class _Req:
    async def json(self):
        return {"count": 2}


# TASK-2279: history/memory mutations carry the service bearer and the user.
def test_mutations_forward_bearer_and_user(monkeypatch: pytest.MonkeyPatch) -> None:
    calls = _serve(monkeypatch)
    who = {"bot_id": "b", "user_id": "alice"}

    async def run() -> None:
        await ws.clear_memory_history(**who)
        await ws.delete_history_message("m1", **who)
        await ws.restore_messages(**who)
        await ws.forget_messages(cast(Request, _Req()), **who)

    asyncio.run(run())
    assert [(c.method, c.url.path) for c in calls] == [
        ("DELETE", "/v1/history"),
        ("DELETE", "/v1/history/m1"),
        ("POST", "/v1/memory/restore"),
        ("POST", "/v1/memory/forget"),
    ]
    for call in calls:
        assert dict(call.url.params) == who
        assert call.headers["Authorization"] == "Bearer " + "t" * 40
    assert json.loads(calls[-1].content) == {"count": 2}


@pytest.mark.parametrize("token", ["", "short"])
def test_mutations_without_a_usable_token_send_no_header(
    monkeypatch: pytest.MonkeyPatch, token: str
) -> None:
    calls = _serve(monkeypatch, token=token)
    asyncio.run(ws.delete_history_message("m1", bot_id="b"))
    assert dict(calls[0].url.params) == {"bot_id": "b"}
    assert "Authorization" not in calls[0].headers


def test_reads_forward_their_filters_without_the_bearer(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    calls = _serve(monkeypatch)

    async def run() -> None:
        await ws.get_memory_history(bot_id="b", limit=5)
        await ws.get_profile("alice")
        await ws.preview_recent_messages(count=3)
        await ws.get_memory_stats(user_id="alice")

    asyncio.run(run())
    assert [(c.url.path, dict(c.url.params)) for c in calls] == [
        ("/v1/history", {"limit": "5", "bot_id": "b"}),
        ("/v1/profiles", {"entity_type": "user", "entity_id": "alice"}),
        ("/v1/memory/preview/recent", {"count": "3"}),
        ("/v1/memory/stats", {"user_id": "alice"}),
    ]
    assert not any("Authorization" in c.headers for c in calls)


def test_llm_bawts_status_passes_through_and_no_answer_is_503(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    _serve(monkeypatch, lambda _r: httpx.Response(403, json={"detail": "no"}))
    assert asyncio.run(ws.get_memory_stats()).status_code == 403

    def down(_request: httpx.Request) -> httpx.Response:
        raise httpx.ConnectError("down")

    for answer in (down, lambda _r: httpx.Response(200, text="not json")):
        _serve(monkeypatch, answer)
        with pytest.raises(HTTPException) as refused:
            asyncio.run(ws.get_memory_stats())
        assert refused.value.status_code == 503
