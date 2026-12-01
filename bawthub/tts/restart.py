"""TTS admin restart through llm-bawt's fenced GPU handoff route (TASK-1171).

The backend no longer touches Docker. A restart is one request to llm-bawt::

    POST {llm}/v1/media/local-video/handoff/tts-restart  {"request_id": ...}
    GET  {llm}/v1/media/local-video/handoff/tts-restart/{request_id}
    Authorization: Bearer <service token>

llm-bawt takes the GPU handoff fence and creates the ``bawthub.restart-tts``
ops job in one transaction, so the restart never races a video handoff. Both
calls answer ``outcome``:

- ``in_progress``: the job has not finished;
- ``held``: the job finished but its outcome is not yet proven (the fence
  stays taken, with a ``reason``); a later read can still release it;
- ``released``: the fence is free again, with the job's final state;
- ``refused``: no job exists for this request.

The POST is idempotent per ``request_id``: a replay reads the same job, so a
transport error is retried with the same id and never starts a second
restart. This module never re-dispatches under a new id.
"""

from __future__ import annotations

import asyncio
from collections.abc import Awaitable, Callable
from dataclasses import dataclass
from typing import Any

import httpx

from bawthub.connections import ServiceTokenError, read_service_token
from bawthub.constants import LLM_SERVER

ROUTE = "/v1/media/local-video/handoff/tts-restart"
REQUEST_TIMEOUT_SEC = 10.0


class RestartRefused(Exception):
    """llm-bawt answered the restart with a definite refusal (4xx)."""

    def __init__(self, code: str, message: str) -> None:
        super().__init__(f"{code}: {message}")
        self.code = code
        self.message = message


class RestartUnreachable(Exception):
    """No definite answer (transport error or any 5xx): the caller retries.

    503 included: llm-bawt can answer 503 after the job exists, so the fence
    and the restart may still be running.
    """


def restart_configured() -> bool:
    """True when the backend holds a usable service token for the route."""
    try:
        return bool(read_service_token())
    except ServiceTokenError:
        return False


def _refusal(response: httpx.Response) -> RestartRefused:
    try:
        detail = response.json().get("detail")
    except (ValueError, AttributeError):
        detail = None
    if isinstance(detail, dict) and isinstance(detail.get("code"), str):
        return RestartRefused(
            detail["code"], str(detail.get("message") or detail["code"])
        )
    code = {401: "unauthorized"}.get(response.status_code, "refused")
    return RestartRefused(
        code, str(detail) if detail else f"HTTP {response.status_code}"
    )


class RestartClient:
    """Async client for the two route calls. Reads the token on every call."""

    def __init__(
        self,
        *,
        base_url: Callable[[], str] = lambda: LLM_SERVER,
        token: Callable[[], str | None] = read_service_token,
        transport: httpx.AsyncBaseTransport | None = None,
    ) -> None:
        self._base_url = base_url
        self._token = token
        self._transport = transport

    #: The record each answer carries next to ``outcome``.
    record = "restart"

    async def _call(self, method: str, path: str, body: dict | None = None) -> dict:
        try:
            token = self._token()
        except ServiceTokenError as exc:
            raise RestartRefused("token_invalid", str(exc)) from None
        if not token:
            raise RestartRefused(
                "token_missing", "the backend has no llm-bawt service token"
            )
        url = f"{self._base_url().rstrip('/')}{path}"
        try:
            async with httpx.AsyncClient(
                transport=self._transport, timeout=REQUEST_TIMEOUT_SEC
            ) as http:
                response = await http.request(
                    method,
                    url,
                    json=body,
                    headers={
                        "Authorization": f"Bearer {token}",
                        "Cache-Control": "no-store",
                    },
                )
        except httpx.HTTPError as exc:
            raise RestartUnreachable(type(exc).__name__) from None
        if 400 <= response.status_code < 500:
            raise _refusal(response)
        if response.status_code != 200:
            raise RestartUnreachable(f"HTTP {response.status_code}")
        try:
            payload = response.json()
        except ValueError:
            raise RestartUnreachable("malformed response") from None
        if not isinstance(payload, dict) or not isinstance(
            payload.get(self.record), dict
        ):
            raise RestartUnreachable("malformed response")
        return payload

    async def start(self, request_id: str) -> dict:
        return await self._call("POST", ROUTE, {"request_id": request_id})

    async def status(self, request_id: str) -> dict:
        return await self._call("GET", f"{ROUTE}/{request_id}")


@dataclass
class Pacing:
    """Deadlines and the clock; tests inject a fake clock and sleep."""

    timeout_s: float
    poll_s: float
    clock: Callable[[], float]
    sleep: Callable[[float], Awaitable[None]] = asyncio.sleep


def _describe(restart: dict) -> str:
    parts = [f"job {restart.get('job_id') or 'none'}"]
    if restart.get("job_state"):
        parts.append(f"state {restart['job_state']}")
    if restart.get("reason"):
        parts.append(f"reason {restart['reason']}")
    return ", ".join(parts)


async def await_release(
    operation: dict[str, Any],
    *,
    client: RestartClient,
    pacing: Pacing,
    log: Callable[[str], None],
) -> dict | None:
    """Start the restart and poll until llm-bawt releases its fence.

    Returns the released ``restart`` record, or None after setting the
    operation's terminal ``failed``/``uncertain`` status. Raises nothing.
    """
    request_id = operation["id"]
    deadline = pacing.clock() + pacing.timeout_s
    started = False
    last: dict | None = None
    while True:
        try:
            payload = await (
                client.status(request_id) if started else client.start(request_id)
            )
        except RestartRefused as exc:
            operation.update(
                status="failed",
                message=f"llm-bawt refused the restart ({exc.code}): {exc.message}",
            )
            return None
        except RestartUnreachable as exc:
            log(f"llm-bawt unreachable ({exc}); retrying")
        else:
            started = True
            outcome, restart = payload.get("outcome"), payload["restart"]
            last = restart
            if outcome == "released":
                log(f"GPU fence released ({_describe(restart)})")
                if (
                    restart.get("job_state") == "failed"
                    and restart.get("dispatched_at") is None
                ):
                    operation.update(
                        status="failed",
                        message=f"The restart job was refused before dispatch ({_describe(restart)}).",
                    )
                    return None
                return restart
            if outcome == "refused":
                operation.update(
                    status="failed",
                    message=f"llm-bawt has no restart job ({_describe(restart)}).",
                )
                return None
            log(f"Restart {outcome} ({_describe(restart)})")
        if pacing.clock() >= deadline:
            detail = _describe(last) if last else "no answer from llm-bawt"
            operation.update(
                status="uncertain",
                message=(
                    f"TTS restart outcome is not proven after {pacing.timeout_s:.0f}s ({detail}). "
                    "The GPU fence stays held until llm-bawt sees the TTS start; it is not retried."
                ),
            )
            return None
        await pacing.sleep(pacing.poll_s)


async def await_healthy(
    operation: dict[str, Any],
    *,
    healthy: Callable[[], Awaitable[bool]],
    pacing: Pacing,
    log: Callable[[str], None],
) -> None:
    """Two consecutive healthy TTS reads complete the restart, else timeout."""
    deadline = pacing.clock() + pacing.timeout_s
    consecutive = 0
    while pacing.clock() < deadline:
        if await healthy():
            consecutive += 1
            log(f"TTS health check passed ({consecutive}/2).")
            if consecutive >= 2:
                operation.update(
                    status="completed",
                    message="Restart completed and health checks passed.",
                )
                return
        else:
            consecutive = 0
            log("TTS not healthy yet.")
        await pacing.sleep(pacing.poll_s)
    operation.update(
        status="timeout",
        message=f"TTS did not become healthy within {pacing.timeout_s:.0f}s after restart.",
    )


async def run_restart(
    operation: dict[str, Any],
    *,
    client: RestartClient,
    healthy: Callable[[], Awaitable[bool]],
    pacing: Pacing,
    log: Callable[[str], None],
) -> None:
    """Fenced restart, then health. Sets the operation's terminal status."""
    log("Requesting a fenced TTS restart from llm-bawt")
    if await await_release(operation, client=client, pacing=pacing, log=log) is None:
        return
    log("Waiting for healthy TTS")
    await await_healthy(operation, healthy=healthy, pacing=pacing, log=log)
