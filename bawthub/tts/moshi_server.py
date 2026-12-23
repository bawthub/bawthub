"""Which Moshi TTS server this install uses (TASK-3023).

An install without its own GPU (Docker on a Mac, a CPU-only box) can point
Moshi voices at another machine's Moshi server through llm-bawt's
``integration/moshi`` connection: a server URL and an optional API key.
Without that connection the install uses its own server from
``BAWTHUB_TTS_URL`` (``TTS_SERVER``) with the default public key.

A saved connection that can't be read right now does not fall back to the
local server: Moshi reports unavailable with the reason, like every other
stored connection (fail closed, never a silent switch of server).

Callers take one :class:`MoshiServer` snapshot per dial or probe and derive
both the URL and the key from it, so a cache refresh can never pair one
server's address with another's key. Async code reads it with
:func:`current_moshi_server`, which keeps the credential request off the
event loop.
"""

from __future__ import annotations

import asyncio
import logging
from dataclasses import dataclass

import websockets

from bawthub.connections import (
    Connection,
    ConnectionSource,
    ConnectionUnavailable,
    ServiceTokenError,
    connections,
    optional_field,
    require_field,
    resolve,
)
from bawthub.constants import HEADERS, TEXT_TO_SPEECH_PATH, TTS_SERVER
from bawthub.websocket_utils import http_to_ws

logger = logging.getLogger(__name__)

KEY = "integration/moshi"
API_KEY_HEADER = "kyutai-api-key"
DEFAULT_API_KEY = HEADERS[API_KEY_HEADER]


@dataclass(frozen=True)
class MoshiServer:
    url: str  # ws:// or wss://
    api_key: str
    remote: bool
    error: str | None = None  # a saved server that can't be used right now

    @property
    def headers(self) -> dict[str, str]:
        return {**HEADERS, API_KEY_HEADER: self.api_key}

    @property
    def installed(self) -> bool:
        """False when this install has no Moshi server by design: no saved
        remote server and the local URL is the installer's
        ``unavailable-tts`` placeholder (no GPU, TASK-3531). Health then
        leaves Moshi out instead of calling it degraded."""
        if self.remote:
            return True
        host = self.url.split("://", 1)[-1].split("/", 1)[0].split(":", 1)[0]
        return bool(host) and not host.startswith("unavailable-")

    @property
    def http_url(self) -> str:
        return self.url.replace("ws://", "http://", 1).replace("wss://", "https://", 1)


LOCAL = MoshiServer(url=TTS_SERVER, api_key=DEFAULT_API_KEY, remote=False)


def _from_connection(conn: Connection) -> MoshiServer:
    url = require_field(KEY, conn, "meta", "url").rstrip("/")
    return MoshiServer(
        url=http_to_ws(url),
        api_key=optional_field(conn, "secret", "api_key") or DEFAULT_API_KEY,
        remote=True,
    )


def _unavailable(reason: str) -> MoshiServer:
    return MoshiServer(url="", api_key="", remote=True, error=reason)


# TASK-3855: the last server llm-bawt named (saved remote, or this install's
# own). Kept while llm-bawt gives no answer, so a slow or restarting app never
# silences speech; any real answer (removed, unauthorized) replaces it.
_last_read: MoshiServer | None = None
_NO_ANSWER = frozenset({"unreachable", "store_unavailable"})
# How long speech waits for a fresh read when it has an earlier one to use.
READ_WAIT_S = 1.0
_reads: set[asyncio.Task] = set()


def moshi_server(
    client: ConnectionSource | None = None, *, keep_last: bool = True
) -> MoshiServer:
    """The saved remote server, else this install's own. Blocking on a cold
    cache (60 s TTL): async callers use :func:`current_moshi_server`."""
    global _last_read
    server = _read_server(client)
    if server.error not in _NO_ANSWER:
        _last_read = None if server.error else server
    elif keep_last and _last_read is not None:
        return _last_read
    return server


def _read_server(client: ConnectionSource | None) -> MoshiServer:
    try:
        found = resolve(
            KEY, from_connection=_from_connection, from_env=lambda: None, client=client
        )
    except ConnectionUnavailable as exc:
        return _unavailable(exc.reason)
    except ServiceTokenError:
        return _unavailable("token_invalid")
    return found or LOCAL


async def current_moshi_server(*, fresh: bool = False) -> MoshiServer:
    """:func:`moshi_server` off the event loop. ``fresh`` drops the cached
    read first, so a just-saved connection is used immediately, and reports
    a failed read instead of using the previous one."""

    def read() -> MoshiServer:
        # forget() takes the client lock, which a cold read holds across its
        # HTTP fetch: both stay in the worker, never on the event loop.
        if fresh:
            connections.forget(KEY)
        return moshi_server(keep_last=not fresh)

    last = _last_read
    task = asyncio.create_task(asyncio.to_thread(read))
    if fresh or last is None:
        return await task
    _reads.add(task)  # keeps a slow read alive; its answer serves later calls
    task.add_done_callback(_reads.discard)
    done, _ = await asyncio.wait({task}, timeout=READ_WAIT_S)
    return task.result() if done else last


async def check_moshi_server() -> dict:
    """What the Integrations Test button shows: which server is in use and
    whether it accepts this install's key. Opens the streaming socket the
    way synthesis does (the handshake checks the key), then closes it.
    Never includes the key."""
    server = await current_moshi_server(fresh=True)
    result: dict = {"remote": server.remote, "endpoint": server.http_url or None}
    if server.error:
        return {
            **result,
            "ok": False,
            "detail": "The saved server settings can't be read right now.",
        }
    try:
        async with asyncio.timeout(5.0):
            ws = await websockets.connect(
                server.url + TEXT_TO_SPEECH_PATH, additional_headers=server.headers
            )
            await ws.close()
    except websockets.InvalidStatus as exc:
        code = exc.response.status_code
        detail = (
            "The server rejected the API key."
            if code in (401, 403)
            else f"The server answered HTTP {code}."
        )
        return {**result, "ok": False, "detail": detail}
    except (TimeoutError, OSError, websockets.WebSocketException):
        return {
            **result,
            "ok": False,
            "detail": "No answer from the server."
            + (
                " It may be asleep or switched off on that machine."
                if server.remote
                else ""
            ),
        }
    return {**result, "ok": True, "detail": None}
