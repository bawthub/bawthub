"""The live avatar service answers only BawtHub's server."""

import asyncio
from typing import Any

import pytest

from avatar_service.access import RequireToken


def _status(path: str, headers: list[tuple[bytes, bytes]]) -> int:
    seen: list[int] = []

    async def app(scope: Any, receive: Any, send: Any) -> None:
        await send({"type": "http.response.start", "status": 200, "headers": []})

    async def send(message: Any) -> None:
        if message["type"] == "http.response.start":
            seen.append(message["status"])

    scope = {"type": "http", "path": path, "headers": headers}
    asyncio.run(RequireToken(app, token="right")(scope, None, send))
    return seen[0]


def test_only_the_shared_token_gets_past_health():
    assert _status("/health", []) == 200
    assert _status("/offer", []) == 401
    assert _status("/offer", [(b"authorization", b"Bearer wrong")]) == 401
    assert _status("/offer", [(b"authorization", b"Bearer right")]) == 200


def test_it_will_not_start_without_a_token():
    with pytest.raises(RuntimeError, match="AVATAR_SERVICE_TOKEN"):
        RequireToken(None, token="")
