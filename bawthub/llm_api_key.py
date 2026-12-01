"""Send the voice backend's API key on every request to llm-bawt (llm-bawt TASK-2380).

llm-bawt exports one key per caller; the deployment points
``LLM_BAWT_API_KEY_FILE`` at this service's. :func:`install` hooks httpx and
requests once at startup so each request whose ``host:port`` is llm-bawt
(``BAWTHUB_LLM_URL`` plus the usual local addresses) carries
``X-LLM-Bawt-Key``. Other hosts never see the key, a header the caller set is
kept, and with no readable key file nothing is added. The file is re-read per
request, so a replaced key needs no restart.
"""

from __future__ import annotations

import os
from collections.abc import Iterable
from typing import Any
from urllib.parse import urlsplit

HEADER_NAME = "X-LLM-Bawt-Key"
FILE_ENV = "LLM_BAWT_API_KEY_FILE"
_BUILTIN = (
    "http://localhost:8642",
    "http://127.0.0.1:8642",
    "http://host.docker.internal:8642",
    "http://app:8642",
)

_installed = False


def _hostport(url: str) -> str | None:
    parts = urlsplit(url)
    try:
        port = parts.port
    except ValueError:
        return None
    if not parts.hostname:
        return None
    scheme = {"ws": "http", "wss": "https"}.get(parts.scheme, parts.scheme)
    return f"{parts.hostname.lower()}:{port or (443 if scheme == 'https' else 80)}"


def llm_hosts() -> frozenset[str]:
    urls = (*_BUILTIN, os.environ.get("BAWTHUB_LLM_URL") or "")
    return frozenset(h for h in (_hostport(u) for u in urls if u) if h)


def key() -> str | None:
    path = (os.environ.get(FILE_ENV) or "").strip()
    if not path:
        return None
    try:
        with open(path, encoding="utf-8") as handle:
            return handle.read().strip() or None
    except OSError:
        return None


def key_for(url: str, existing: Iterable[str]) -> str | None:
    """The key to add for ``url``, or None (not llm-bawt, already set, or no key)."""
    if _hostport(url) not in llm_hosts():
        return None
    if any(k.lower() == HEADER_NAME.lower() for k in existing):
        return None
    return key()


def _patch_httpx() -> None:
    try:
        import httpx
    except ImportError:
        return

    def add(request: httpx.Request) -> None:
        value = key_for(str(request.url), request.headers.keys())
        if value:
            request.headers[HEADER_NAME] = value

    sync_send, async_send = httpx.Client.send, httpx.AsyncClient.send

    def send(
        self: httpx.Client, request: httpx.Request, *args: Any, **kwargs: Any
    ) -> httpx.Response:
        add(request)
        return sync_send(self, request, *args, **kwargs)

    async def asend(
        self: httpx.AsyncClient, request: httpx.Request, *args: Any, **kwargs: Any
    ) -> httpx.Response:
        add(request)
        return await async_send(self, request, *args, **kwargs)

    httpx.Client.send, httpx.AsyncClient.send = send, asend

    # httpx follows redirects inside send() and copies every header but
    # Authorization to the next hop; strip the key from any hop that leaves
    # llm-bawt.
    # BaseClient and its _redirect_headers are httpx internals, patched
    # deliberately; there is no public redirect-header hook.
    base: Any = httpx._client.BaseClient  # pyright: ignore[reportPrivateUsage]
    redirect_headers: Any = base._redirect_headers

    def _redirect_headers(
        self: Any, request: httpx.Request, url: httpx.URL, method: str
    ) -> httpx.Headers:
        headers: httpx.Headers = redirect_headers(self, request, url, method)
        if _hostport(str(url)) not in llm_hosts():
            headers.pop(HEADER_NAME, None)
        return headers

    base._redirect_headers = _redirect_headers


def _patch_requests() -> None:
    try:
        import requests
    except ImportError:
        return

    original = requests.Session.send

    def send(
        self: requests.Session, request: requests.PreparedRequest, **kwargs: Any
    ) -> requests.Response:
        value = key_for(request.url or "", request.headers.keys())
        if value:
            request.headers[HEADER_NAME] = value
        return original(self, request, **kwargs)

    requests.Session.send = send

    # requests strips only Authorization on a cross-host redirect; strip the
    # key from any hop that leaves llm-bawt.
    rebuild_auth = requests.Session.rebuild_auth

    def _rebuild_auth(
        self: requests.Session,
        prepared_request: requests.PreparedRequest,
        response: requests.Response,
    ) -> None:
        rebuild_auth(self, prepared_request, response)
        if _hostport(prepared_request.url or "") not in llm_hosts():
            prepared_request.headers.pop(HEADER_NAME, None)

    requests.Session.rebuild_auth = _rebuild_auth


def install() -> None:
    """Hook httpx and requests once per process."""
    global _installed
    if _installed:
        return
    _installed = True
    _patch_httpx()
    _patch_requests()
