"""TASK-3023: Moshi voices can use another machine's Moshi server."""

import asyncio
import threading

import pytest

from bawthub.connections import Connection, ConnectionKey, ConnectionUnavailable
from bawthub.tts import moshi_server as module
from bawthub.tts.moshi_server import (
    DEFAULT_API_KEY,
    LOCAL,
    current_moshi_server,
    moshi_server,
)


@pytest.fixture(autouse=True)
def nothing_read_before(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(module, "_last_read", None)


class Fixed:
    def __init__(self, result: Connection | Exception | None) -> None:
        self.result = result

    def get(self, key: ConnectionKey, /) -> Connection | None:
        assert key == "integration/moshi"
        if isinstance(self.result, Exception):
            raise self.result
        return self.result


def test_no_connection_uses_the_local_server():
    assert moshi_server(Fixed(None)) == LOCAL


def test_a_saved_server_is_used_as_websocket_with_its_key():
    server = moshi_server(
        Fixed(
            Connection(
                meta={"url": "https://gpu.example:8089/"}, secret={"api_key": "k"}
            )
        )
    )
    assert server.url == "wss://gpu.example:8089"
    assert server.http_url == "https://gpu.example:8089"
    assert server.headers["kyutai-api-key"] == "k"
    assert server.remote


def test_no_key_sends_the_default_public_key():
    server = moshi_server(
        Fixed(Connection(meta={"url": "http://gpu.example:8089"}, secret={}))
    )
    assert server.url == "ws://gpu.example:8089"
    assert server.headers["kyutai-api-key"] == DEFAULT_API_KEY


def test_an_unusable_record_is_unavailable_not_local():
    server = moshi_server(
        Fixed(ConnectionUnavailable("integration/moshi", "not_connected"))
    )
    assert server.error == "not_connected" and server.remote
    assert server.url == "" and server.api_key == ""
    assert moshi_server(Fixed(Connection(meta={}, secret={}))).error


def test_placeholder_local_server_is_not_installed():
    """TASK-3531: a GPU-less install's placeholder Moshi URL isn't a Moshi
    server, so health leaves Moshi out rather than calling it degraded."""
    from bawthub.tts.moshi_server import MoshiServer

    absent = MoshiServer(url="ws://unavailable-tts:8080", api_key="k", remote=False)
    assert not absent.installed
    assert MoshiServer(url="ws://localhost:8089", api_key="k", remote=False).installed
    assert MoshiServer(url="ws://gpu.example:8089", api_key="k", remote=True).installed


SAVED = Connection(meta={"url": "http://gpu.example:8089"}, secret={"api_key": "k"})


def unavailable(reason: str) -> Fixed:
    return Fixed(ConnectionUnavailable("integration/moshi", reason))


@pytest.mark.parametrize("saved", [SAVED, None])
@pytest.mark.parametrize("reason", ["unreachable", "store_unavailable"])
def test_a_silent_app_keeps_the_last_server(saved: Connection | None, reason: str):
    """TASK-3855: a slow or restarting llm-bawt doesn't stop speech."""
    before = moshi_server(Fixed(saved))
    assert moshi_server(unavailable(reason)) == before
    assert moshi_server(unavailable(reason), keep_last=False).error == reason


def test_a_silent_app_never_means_local_before_any_read():
    server = moshi_server(unavailable("unreachable"))
    assert server.error == "unreachable" and server.url == ""


def test_a_real_answer_replaces_the_last_server():
    moshi_server(Fixed(SAVED))
    assert moshi_server(unavailable("unauthorized")).error == "unauthorized"
    assert moshi_server(unavailable("unreachable")).error == "unreachable"
    moshi_server(Fixed(SAVED))
    assert moshi_server(Fixed(None)) == LOCAL
    assert moshi_server(unavailable("unreachable")) == LOCAL


def test_a_slow_read_uses_the_last_server(monkeypatch: pytest.MonkeyPatch):
    last = moshi_server(Fixed(SAVED))
    release = threading.Event()

    def slow(_client: object) -> object:
        release.wait(5)
        return LOCAL

    monkeypatch.setattr(module, "_read_server", slow)
    monkeypatch.setattr(module, "READ_WAIT_S", 0.02)

    async def main() -> None:
        assert await current_moshi_server() == last
        release.set()
        await asyncio.gather(*vars(module)["_reads"])
        assert await current_moshi_server() == LOCAL

    asyncio.run(main())
