"""Only BawtHub's server may use the avatar service (it listens on the LAN)."""

import hmac
from typing import Any

OPEN_PATHS = {"/health"}  # the container's own health check


class RequireToken:
    """ASGI middleware: 401 without `Authorization: Bearer <token>`."""

    def __init__(self, app: Any, token: str) -> None:
        if not token:
            raise RuntimeError("AVATAR_SERVICE_TOKEN is required")
        self.app = app
        self.expected = f"Bearer {token}".encode()

    async def __call__(self, scope: Any, receive: Any, send: Any) -> None:
        if scope["type"] == "http" and scope["path"] not in OPEN_PATHS:
            sent = dict(scope["headers"]).get(b"authorization", b"")
            if not hmac.compare_digest(sent, self.expected):
                await send(
                    {
                        "type": "http.response.start",
                        "status": 401,
                        "headers": [(b"content-type", b"application/json")],
                    }
                )
                await send(
                    {"type": "http.response.body", "body": b'{"detail":"unauthorized"}'}
                )
                return
        await self.app(scope, receive, send)
