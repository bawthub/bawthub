"""The one way this service talks to llm-bawt over HTTP (TASK-4020).

llm-bawt exports one API key per caller; the deployment points
``LLM_BAWT_API_KEY_FILE`` at this service's. Clients from :func:`client` and
:func:`sync_client` send it as ``X-LLM-Bawt-Key`` to llm-bawt only
(``BAWTHUB_LLM_URL`` plus the usual local addresses). httpx runs the hook on
every hop, so a redirect that leaves llm-bawt loses the key. The file is
re-read per request, so a replaced key needs no restart, and with no readable
file nothing is added.

The service bearer some routes also need is ``connections.service_headers``.
"""

from __future__ import annotations

import asyncio
import os
from collections.abc import Callable
from dataclasses import dataclass
from typing import Any
from urllib.parse import urlsplit

import httpx

from bawthub.constants import LLM_SERVER

HEADER_NAME = "X-LLM-Bawt-Key"
FILE_ENV = "LLM_BAWT_API_KEY_FILE"
_BUILTIN = (
    "http://localhost:8642",
    "http://127.0.0.1:8642",
    "http://host.docker.internal:8642",
    "http://app:8642",
)

#: What a failed :func:`request_json` raises.
FAILURES = (httpx.HTTPError, ValueError, TimeoutError)


def _hostport(url: str) -> str | None:
    parts = urlsplit(url)
    try:
        port = parts.port
    except ValueError:
        return None
    if not parts.hostname:
        return None
    return (
        f"{parts.hostname.lower()}:{port or (443 if parts.scheme == 'https' else 80)}"
    )


def _llm_hosts() -> frozenset[str]:
    urls = (*_BUILTIN, os.environ.get("BAWTHUB_LLM_URL") or "")
    return frozenset(h for h in (_hostport(u) for u in urls if u) if h)


def _key() -> str | None:
    path = (os.environ.get(FILE_ENV) or "").strip()
    if not path:
        return None
    try:
        with open(path, encoding="utf-8") as handle:
            return handle.read().strip() or None
    except OSError:
        return None


def _apply_key(request: httpx.Request) -> None:
    if _hostport(str(request.url)) not in _llm_hosts():
        request.headers.pop(HEADER_NAME, None)
    elif HEADER_NAME not in request.headers and (value := _key()):
        request.headers[HEADER_NAME] = value


async def _apply_key_async(request: httpx.Request) -> None:
    _apply_key(request)


def client(timeout: float | httpx.Timeout, **kwargs: Any) -> httpx.AsyncClient:
    """An async client that carries this service's llm-bawt key."""
    return httpx.AsyncClient(
        timeout=timeout, event_hooks={"request": [_apply_key_async]}, **kwargs
    )


def sync_client(timeout: float, **kwargs: Any) -> httpx.Client:
    """:func:`client` for code that runs in a thread."""
    return httpx.Client(
        timeout=timeout, event_hooks={"request": [_apply_key]}, **kwargs
    )


def sent_trace(on_sent: Callable[[], None]) -> dict[str, Any]:
    """httpx ``extensions`` that call ``on_sent`` once a request is fully out."""

    async def trace(event: str, _info: dict[str, Any]) -> None:
        if event.endswith("send_request_body.complete"):
            on_sent()

    return {"trace": trace}


async def request_json(
    method: str, path: str, *, deadline: float, **kwargs: Any
) -> Any:
    """The JSON answer of one llm-bawt route, or one of :data:`FAILURES`.

    ``deadline`` covers the whole request; httpx's own timeout is per phase.
    """
    async with asyncio.timeout(deadline):
        async with client(deadline) as http:
            response = await http.request(
                method, f"{LLM_SERVER.rstrip('/')}{path}", **kwargs
            )
    response.raise_for_status()
    return response.json()


@dataclass(frozen=True)
class LLMEndpoint:
    """Where a call's chat completions go."""

    base_url: str = f"{LLM_SERVER}/v1"
    api_key: str | None = None

    def url(self, path: str) -> str:
        return f"{self.base_url.rstrip('/')}{path}"

    @property
    def headers(self) -> dict[str, str]:
        return {"Authorization": f"Bearer {self.api_key or 'EMPTY'}"}
