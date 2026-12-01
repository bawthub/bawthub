"""Require the BawtHub frontend's proxy credential on voice backend routes.

The browser reaches this backend only through the Hono same-origin
``/api/v1/*`` proxy, which applies sign-in and injects ``PROXY_TOKEN_HEADER``.
When ``BAWTHUB_VOICE_REQUIRE_PROXY_TOKEN_FILE`` is set, every HTTP and
WebSocket request except the health probes must carry that credential, so a
route that bypasses Hono (an edge rule, a LAN port) cannot skip sign-in.

Unset means no enforcement (the previous behavior). Set but missing, empty,
unreadable or too short fails closed: every guarded request is refused.
"""

from __future__ import annotations

import argparse
import hmac
import logging
import os
from collections.abc import Mapping

from starlette.types import ASGIApp, Receive, Scope, Send

from bawthub.connections import ServiceTokenError, read_service_token

logger = logging.getLogger(__name__)

PROXY_TOKEN_HEADER = "x-bawthub-voice-proxy-token"
# Set only by the Hono proxy beside the token: the user a signed-in non-admin
# upgrade is pinned to (TASK-2373).
VOICE_USER_HEADER = "x-bawthub-voice-user"
REQUIRE_ENV = "BAWTHUB_VOICE_REQUIRE_PROXY_TOKEN_FILE"
MODE_ENV = "BAWTHUB_VOICE_PROXY_AUTH_MODE"
VOICE_PROXY_TOKEN_LABEL = b"bawthub/voice-proxy/v1"
EXEMPT_PATHS = frozenset({"/v1/health", "/api/build_info"})


class ProxyTokenUnavailable(Exception):
    """Enforcement is configured but the expected credential is unusable."""


def derive_proxy_token(seed: str) -> str:
    """Domain-separated HMAC-SHA256; shared with Hono's voiceProxyToken.ts."""
    return hmac.new(
        seed.strip().encode("utf-8"), VOICE_PROXY_TOKEN_LABEL, "sha256"
    ).hexdigest()


def _proxy_seed(env: Mapping[str, str]) -> str | None:
    path = (env.get(REQUIRE_ENV) or "").strip()
    if not path:
        return None
    try:
        token = read_service_token({"BAWTHUB_SERVICE_TOKEN_FILE": path})
    except ServiceTokenError as exc:
        raise ProxyTokenUnavailable(str(exc)) from None
    if not token:  # pragma: no cover - the loader raises for an empty file
        raise ProxyTokenUnavailable(f"{REQUIRE_ENV} is empty")
    return token


def expected_proxy_token(env: Mapping[str, str] | None = None) -> str | None:
    """Select exactly one wire format; unset deployment mode stays legacy."""
    env = os.environ if env is None else env
    token = _proxy_seed(env)
    if token is None:
        return None
    mode = env.get(MODE_ENV, "legacy")
    if mode not in ("legacy", "derived-v1"):
        raise ProxyTokenUnavailable("Voice proxy authentication mode is invalid")
    return derive_proxy_token(token) if mode == "derived-v1" else token


def proxy_token_admits(
    presented: str | None, env: Mapping[str, str] | None = None
) -> bool:
    try:
        expected = expected_proxy_token(env)
    except ProxyTokenUnavailable as exc:
        logger.error("voice proxy credential unavailable, refusing: %s", exc)
        return False
    if expected is None:
        return True
    if not presented:
        return False
    return hmac.compare_digest(presented.encode(), expected.encode())


def _header(scope: Scope, name: str) -> str | None:
    key = name.encode("latin-1")
    for k, v in scope.get("headers") or ():
        if k.lower() == key:
            return v.decode("latin-1")
    return None


class ProxyTokenMiddleware:
    """Pure ASGI so it covers WebSocket upgrades as well as HTTP."""

    def __init__(self, app: ASGIApp, env: Mapping[str, str] | None = None) -> None:
        self.app = app
        self.env = env

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if (
            scope["type"] not in ("http", "websocket")
            or scope.get("path") in EXEMPT_PATHS
        ):
            await self.app(scope, receive, send)
            return
        if proxy_token_admits(_header(scope, PROXY_TOKEN_HEADER), self.env):
            await self.app(scope, receive, send)
            return
        if scope["type"] == "websocket":
            # Refuse before accept: the server answers the handshake with 403.
            await send({"type": "websocket.close", "code": 1008})
            return
        await send(
            {
                "type": "http.response.start",
                "status": 401,
                "headers": [(b"content-type", b"application/json")],
            }
        )
        await send({"type": "http.response.body", "body": b'{"error":"unauthorized"}'})


def main(argv: list[str] | None = None) -> None:
    """Print only the narrow credential for direct voice clients, never its seed."""
    parser = argparse.ArgumentParser(
        description="Derive the configured voice proxy credential"
    )
    parser.add_argument("--print-derived-token", action="store_true", required=True)
    parser.parse_args(argv)
    try:
        token = _proxy_seed(os.environ)
    except ProxyTokenUnavailable:
        parser.error("Voice proxy credential seed is unavailable")
    if token is None:
        parser.error(f"{REQUIRE_ENV} must point to the configured seed file")
    print(derive_proxy_token(token))


if __name__ == "__main__":
    main()
