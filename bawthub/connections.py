"""Credentials the voice backend reads from llm-bawt's connection store
(TASK-1476) instead of holding them in env::

    GET {llm}/v1/internal/connections/{kind}/{id}
    Authorization: Bearer <service token>

    200 {kind, id, status: "connected", meta: {...}, secret: {...}}
    404 not_configured   -> None: the caller may use its legacy env fallback
    409 not_connected    -> raises ConnectionUnavailable; no env fallback
    503 unreadable | store_unavailable -> raises; no env fallback
    401                  -> raises (bad bearer); no env fallback

Only a 404, or an install with no service token at all (it has no way to
reach the route), may fall back to env. A record that exists but cannot be
used is never silently replaced by a stale env value. Secret values are never
logged or put in an exception message: errors name the connection and a
reason only.

Mirrors ``frontend/server/lib/connections.ts``: results are cached per
connection for 60s, and a failure is remembered for 5s so an llm-bawt outage
is not hammered.
"""

from __future__ import annotations

import asyncio
import logging
import os
import threading
import time
from collections.abc import Callable, Mapping
from dataclasses import dataclass
from typing import Literal, Protocol, TypeVar

import httpx

from bawthub.constants import LLM_SERVER
from bawthub.llm_client import sync_client

logger = logging.getLogger(__name__)

ConnectionKey = Literal[
    "provider/xai",
    "integration/unraid",
    "integration/object-store",
    "integration/azure-speech",
    "integration/home-assistant",
    "integration/moshi",
]

CACHE_TTL_SEC = 60.0
RETRY_INTERVAL_SEC = 5.0
TIMEOUT_SEC = 5.0
MIN_SERVICE_TOKEN_LENGTH = 32


class ServiceTokenError(Exception):
    """A service token is configured but unusable (unreadable, empty, short)."""


def read_service_token(env: Mapping[str, str] | None = None) -> str | None:
    """The configured service token, or None when none is set.

    ``BAWTHUB_SERVICE_TOKEN_FILE`` wins over ``BAWTHUB_SERVICE_TOKEN``, the
    value is trimmed, and it is re-read on every call so rotating the file
    needs no restart. Same rules as ``server/lib/auth/serviceToken.ts``.
    """
    env = os.environ if env is None else env
    path = (env.get("BAWTHUB_SERVICE_TOKEN_FILE") or "").strip()
    if path:
        try:
            with open(path, encoding="utf-8") as fh:
                raw = fh.read()
        except OSError as exc:
            raise ServiceTokenError(
                f"BAWTHUB_SERVICE_TOKEN_FILE is not readable: {exc.strerror}"
            ) from None
    else:
        raw = env.get("BAWTHUB_SERVICE_TOKEN")
    token = (raw or "").strip()
    if not token:
        if path:
            raise ServiceTokenError("BAWTHUB_SERVICE_TOKEN_FILE is empty")
        return None
    if len(token) < MIN_SERVICE_TOKEN_LENGTH:
        raise ServiceTokenError(
            f"the service token must be at least {MIN_SERVICE_TOKEN_LENGTH} characters"
        )
    return token


def service_headers() -> dict[str, str]:
    """The bearer llm-bawt's protected routes require (TASK-2279).

    Empty when no token is configured or it is unusable; llm-bawt then refuses
    the call, which is the correct outcome, so this never raises.
    """
    try:
        token = read_service_token()
    except ServiceTokenError as exc:
        logger.error("service token unusable for llm-bawt: %s", exc)
        return {}
    return {"Authorization": f"Bearer {token}"} if token else {}


class ConnectionUnavailable(Exception):
    """A configured connection that cannot be used right now. Never falls back to env."""

    def __init__(self, key: ConnectionKey, reason: str) -> None:
        super().__init__(f"connection {key} unavailable: {reason}")
        self.key = key
        self.reason = reason


@dataclass(frozen=True)
class Connection:
    meta: dict[str, str]
    secret: dict[str, str]


Getter = Callable[[str, dict[str, str]], httpx.Response]


def _http_get(url: str, headers: dict[str, str]) -> httpx.Response:
    with sync_client(TIMEOUT_SEC) as client:
        return client.get(url, headers=headers)


def _string_record(value: object) -> dict[str, str] | None:
    if value is None:
        return {}
    if not isinstance(value, dict):
        return None
    if not all(isinstance(k, str) and isinstance(v, str) for k, v in value.items()):
        return None
    return dict(value)


_STATUS_FAILURES = {401: "unauthorized", 409: "not_connected"}


class ConnectionSource(Protocol):
    """Anything that reads a connection: the real client, or a test double."""

    def get(self, key: ConnectionKey, /) -> Connection | None: ...


class ConnectionClient:
    """Thread-safe, cached reader for the internal connection route."""

    def __init__(
        self,
        *,
        get: Getter = _http_get,
        base_url: Callable[[], str] = lambda: LLM_SERVER,
        token: Callable[[], str | None] = read_service_token,
        now: Callable[[], float] = time.monotonic,
    ) -> None:
        self._get = get
        self._base_url = base_url
        self._token = token
        self._now = now
        self._lock = threading.Lock()
        self._cache: dict[str, tuple[Connection | None, float]] = {}
        self._failures: dict[str, tuple[ConnectionUnavailable, float]] = {}
        self._warned_no_token = False

    def _load(self, key: ConnectionKey) -> Connection | None:
        try:
            token = self._token()
        except ServiceTokenError:
            raise ConnectionUnavailable(key, "token_invalid") from None
        if not token:
            # No token means this install cannot reach the route at all: the
            # same state as "not configured", so the legacy env path applies.
            if not self._warned_no_token:
                self._warned_no_token = True
                logger.warning(
                    "[connections] no service token configured; credentials come from legacy env only"
                )
            return None
        url = f"{self._base_url().rstrip('/')}/v1/internal/connections/{key}"
        try:
            res = self._get(
                url, {"Authorization": f"Bearer {token}", "Cache-Control": "no-store"}
            )
        except httpx.HTTPError:
            raise ConnectionUnavailable(key, "unreachable") from None
        if res.status_code == 404:
            return None
        if res.status_code == 503:
            try:
                detail = res.json().get("detail")
            except (ValueError, AttributeError):
                detail = None
            raise ConnectionUnavailable(
                key, "unreadable" if detail == "unreadable" else "store_unavailable"
            )
        if res.status_code != 200:
            raise ConnectionUnavailable(
                key, _STATUS_FAILURES.get(res.status_code, "unexpected_status")
            )
        try:
            body = res.json()
        except ValueError:
            body = None
        if not isinstance(body, dict) or body.get("status") != "connected":
            raise ConnectionUnavailable(key, "malformed")
        meta = _string_record(body.get("meta"))
        secret = _string_record(body.get("secret"))
        if meta is None or secret is None:
            raise ConnectionUnavailable(key, "malformed")
        return Connection(meta=meta, secret=secret)

    def forget(self, key: ConnectionKey) -> None:
        """Drop the cached read so the next get() asks llm-bawt again
        (a Test button right after a save)."""
        with self._lock:
            self._cache.pop(key, None)
            self._failures.pop(key, None)

    def get(self, key: ConnectionKey) -> Connection | None:
        """The connection, or None when llm-bawt has none configured (404 /
        no token). Raises ConnectionUnavailable for every other outcome."""
        with self._lock:
            now = self._now()
            hit = self._cache.get(key)
            if hit is not None and now - hit[1] < CACHE_TTL_SEC:
                return hit[0]
            failed = self._failures.get(key)
            if failed is not None and now - failed[1] < RETRY_INTERVAL_SEC:
                raise failed[0]
            try:
                value = self._load(key)
            except ConnectionUnavailable as exc:
                self._failures[key] = (exc, self._now())
                self._cache.pop(key, None)
                logger.warning("[connections] %s", exc)
                raise
            self._cache[key] = (value, self._now())
            self._failures.pop(key, None)
            return value


connections = ConnectionClient()


def require_field(
    key: ConnectionKey, conn: Connection, part: Literal["meta", "secret"], name: str
) -> str:
    """A required field of a connected record; a missing one is malformed, never env."""
    value = (getattr(conn, part).get(name) or "").strip()
    if not value:
        raise ConnectionUnavailable(key, "malformed")
    return value


def optional_field(
    conn: Connection, part: Literal["meta", "secret"], name: str
) -> str | None:
    return (getattr(conn, part).get(name) or "").strip() or None


_warned_env: set[str] = set()
_warned_env_lock = threading.Lock()


def note_legacy_env(
    key: ConnectionKey, names: list[str], env: Mapping[str, str] | None = None
) -> None:
    """Log, once per process and env name, that a deprecated env fallback is
    in use. Names the variable and its replacement connection, never the value."""
    env = os.environ if env is None else env
    with _warned_env_lock:
        for name in names:
            if not (env.get(name) or "").strip() or name in _warned_env:
                continue
            _warned_env.add(name)
            logger.warning(
                "[connections] %s is a deprecated env fallback; configure the %s connection in llm-bawt instead",
                name,
                key,
            )


def reset_legacy_env_warnings() -> None:
    """Test hook: forget which deprecation warnings were already logged."""
    with _warned_env_lock:
        _warned_env.clear()


T = TypeVar("T")


def resolve(
    key: ConnectionKey,
    *,
    from_connection: Callable[[Connection], T],
    from_env: Callable[[], T | None],
    client: ConnectionSource | None = None,
) -> T | None:
    """A consumer's config: the llm-bawt connection when it exists, otherwise
    (404 / no token only) the legacy env reader. Any other outcome raises
    ConnectionUnavailable, so a broken record never becomes a stale env value."""
    conn = (client or connections).get(key)
    return from_connection(conn) if conn is not None else from_env()


def read_credentials(fetch: Callable[[], T | None]) -> T | None:
    """A consumer's credentials now; an unusable connection is None (fail
    closed), never an env value. The caller re-reads on its next probe."""
    try:
        return fetch()
    except ConnectionUnavailable:
        return None


async def refresh_credentials(fetch: Callable[[], T | None]) -> T | None:
    """:func:`read_credentials` off the event loop."""
    return await asyncio.to_thread(read_credentials, fetch)
