"""TASK-3023: Moshi voices can use another machine's Moshi server."""

from bawthub.connections import Connection, ConnectionKey, ConnectionUnavailable
from bawthub.tts.moshi_server import DEFAULT_API_KEY, LOCAL, moshi_server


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
