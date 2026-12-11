"""Moshi TTS idle sleep and wake-on-use (TASK-1678).

After ``idle_sleep_minutes`` (Moshi TTS setting, 0 = off) with no real voice
use and nothing open, the backend asks llm-bawt's fenced GPU handoff to stop
TTS, which frees its VRAM. The next real use starts it again and waits for
Moshi's own listener before connecting. STT always stays up.

    POST {llm}/v1/media/local-video/handoff/tts-power  {"action", "request_id"}
    GET  {llm}/v1/media/local-video/handoff/tts-power/{action}/{request_id}

Both answer ``outcome`` (in_progress | held | released | refused) and the GPU
``owner``; only a status read releases the fence, so a started sleep or wake is
polled until it resolves, never abandoned under a new id. Callers waiting for a
wake have their own deadline; the wake itself keeps going.

Availability probes never wake TTS and never reset the idle clock: while TTS
is not awake they report its power state without opening a Moshi socket.
"""

from __future__ import annotations

import asyncio
import logging
import time
import uuid
from collections.abc import Awaitable, Callable
from typing import Literal

import httpx

from bawthub.constants import LLM_SERVER
from bawthub.tts.moshi_server import current_moshi_server
from bawthub.tts.restart import RestartClient, RestartRefused, RestartUnreachable

logger = logging.getLogger(__name__)

ROUTE = "/v1/media/local-video/handoff/tts-power"
GPU_STATUS_ROUTE = "/v1/media/local-video/gpu"
ASLEEP_OWNER = "asleep"
WATCH_MAX_SEC = 60.0  # Setting changes take effect within this.
POLL_SEC = 1.0
POLL_MAX_SEC = 10.0  # Backoff cap for a held fence.
READY_TIMEOUT_SEC = 120.0  # Moshi's own model load after the container starts.
WAIT_TIMEOUT_SEC = 150.0  # How long one request waits for a wake.
WAKE_RETRY_SEC = 30.0  # After a failed or timed-out wait, requests fail fast this long.
SYNC_RETRY_SEC = 5.0  # Retry an unreadable startup GPU status this often.

PowerState = Literal["awake", "sleeping", "asleep", "waking"]


class TtsAsleep(Exception):
    """TTS could not be woken for this request."""


class PowerClient(RestartClient):
    """The two tts-power route calls; same auth and error mapping as restart."""

    record = "power"

    async def start(self, action: str, request_id: str) -> dict:  # type: ignore[override]
        return await self._call(
            "POST", ROUTE, {"action": action, "request_id": request_id}
        )

    async def status(self, action: str, request_id: str) -> dict:  # type: ignore[override]
        return await self._call("GET", f"{ROUTE}/{action}/{request_id}")


async def moshi_listening() -> bool:
    """Moshi's own readiness: its HTTP listener answers once the model loaded."""
    server = await current_moshi_server()
    if server.error:
        return False
    try:
        async with httpx.AsyncClient(timeout=2.0) as http:
            response = await http.get(server.http_url + "/api/build_info")
        return response.status_code == 200
    except httpx.HTTPError:
        return False


async def gpu_handoff() -> dict | None:
    """llm-bawt's GPU handoff status, or None when unreadable."""
    try:
        async with httpx.AsyncClient(timeout=10.0) as http:
            response = await http.get(LLM_SERVER.rstrip("/") + GPU_STATUS_ROUTE)
        if response.status_code != 200:
            return None
        payload = response.json()
        return payload if isinstance(payload, dict) else None
    except (httpx.HTTPError, ValueError):
        return None


def _open_power_request(handoff: dict) -> tuple[str, str] | None:
    """The sleep or wake still holding the fence: (action, request_id)."""
    power = handoff.get("tts_power")
    if not isinstance(power, dict):
        return None
    action, request_id = power.get("action"), power.get("request_id")
    if action in ("sleep", "wake") and isinstance(request_id, str) and request_id:
        return action, request_id
    return None


def configured_idle_sec() -> float:
    """``idle_sleep_minutes`` from the Moshi settings, in seconds (0 = off)."""
    from typing import cast

    from bawthub.tts.settings.models import MoshiSettings
    from bawthub.tts.settings.store import get_store

    settings = cast(MoshiSettings, get_store().snapshot().settings["moshi"])
    return float(settings.idle_sleep_minutes) * 60.0


class TtsPower:
    """Process-local TTS power state. Single backend worker, one event loop."""

    def __init__(
        self,
        *,
        client: PowerClient | None = None,
        busy: Callable[[], bool],
        idle_sec: Callable[[], float] = configured_idle_sec,
        ready: Callable[[], Awaitable[bool]] = moshi_listening,
        clock: Callable[[], float] = time.monotonic,
        sleep: Callable[[float], Awaitable[None]] = asyncio.sleep,
        poll_s: float = POLL_SEC,
        ready_timeout_s: float = READY_TIMEOUT_SEC,
        wait_timeout_s: float = WAIT_TIMEOUT_SEC,
        handoff: Callable[[], Awaitable[dict | None]] = gpu_handoff,
    ) -> None:
        self._client = client or PowerClient()
        self._handoff = handoff
        self._busy = busy
        self._idle_sec = idle_sec
        self._ready = ready
        self._clock = clock
        self._sleep = sleep
        self._poll_s = poll_s
        self._ready_timeout_s = ready_timeout_s
        self._wait_timeout_s = wait_timeout_s
        self.state: PowerState = "awake"
        self.last_use = clock()
        self.last_error: str | None = None
        self._sleep_task: asyncio.Task | None = None
        self._wake_task: asyncio.Task | None = None
        self._watch_task: asyncio.Task | None = None
        self._fail_fast_until: float | None = None
        # False until one GPU handoff read succeeds: an unreadable startup
        # lookup is not evidence that TTS is awake (Codex recheck, TASK-1678).
        self.synced = False
        self._sync_task: asyncio.Task | None = None

    NOT_LISTENING_PREFIX = "Moshi not listening"

    def note_listening(self) -> None:
        """Moshi answered a probe while awake: a slow wake that missed the
        ready deadline has recovered, so clear that error (TASK-2425)."""
        if (
            self.state == "awake"
            and self.last_error is not None
            and self.last_error.startswith(self.NOT_LISTENING_PREFIX)
        ):
            logger.info("TTS is listening again; clearing: %s", self.last_error)
            self.last_error = None

    # ── Use and the idle deadline ────────────────────────────────────────
    def note_use(self) -> None:
        """Real use (never a probe): restarts the idle clock."""
        self.last_use = self._clock()

    def start(self) -> None:
        """Start the idle watcher on the running loop (backend lifespan)."""
        if self._watch_task is None or self._watch_task.done():
            self._watch_task = asyncio.create_task(self._watch(), name="tts-idle-watch")

    def stop(self) -> None:
        """Stop the watcher. A sleep or wake already started finishes."""
        if self._watch_task is not None:
            self._watch_task.cancel()
            self._watch_task = None

    async def sync_from_gpu(
        self, read: Callable[[], Awaitable[dict | None]] | None = None
    ) -> None:
        """After a backend restart, adopt TTS's power state. A sleep or wake an
        earlier backend started may still hold the fence; only a status read of
        that same request releases it, so resume polling it (never a new POST).
        An unreadable status leaves ``synced`` False; the watcher retries it and
        real use reconciles first."""
        handoff = await (read or self._handoff)()
        if handoff is None:
            logger.info("GPU status unreadable; TTS power state unknown, retrying")
            return
        if self.synced or self.state != "awake":
            self.synced = True
            return
        self.synced = True
        open_request = _open_power_request(handoff)
        if open_request is not None:
            action, request_id = open_request
            logger.info("Resuming the TTS %s started before this restart", action)
            if action == "sleep":
                self.state = "sleeping"
                self._sleep_task = asyncio.create_task(
                    self._run_sleep(request_id), name="tts-sleep"
                )
            else:
                self.state = "waking"
                self._wake_task = asyncio.create_task(
                    self._run_wake(request_id), name="tts-wake"
                )
        elif handoff.get("owner") == ASLEEP_OWNER:
            self.state = "asleep"
            logger.info("TTS is asleep per the GPU handoff; it wakes on the next use")

    async def _reconcile(self) -> None:
        """One shared startup-state read, however many callers ask at once."""
        if self._sync_task is None or self._sync_task.done():
            self._sync_task = asyncio.create_task(self.sync_from_gpu(), name="tts-sync")
        await asyncio.shield(self._sync_task)

    async def _watch(self) -> None:
        """The one idle deadline timer: sleeps until the deadline (capped so a
        settings change is picked up), then sleeps TTS if nothing used it.
        Until the GPU handoff has been read once it retries that read instead."""
        while True:
            if not self.synced:
                try:
                    await self._reconcile()
                except Exception as exc:  # pragma: no cover - defensive
                    logger.warning("TTS power reconcile failed: %r", exc)
                if not self.synced:
                    await self._sleep(SYNC_RETRY_SEC)
                    continue
            try:
                idle = await asyncio.to_thread(self._idle_sec)
            except Exception as exc:
                logger.warning("TTS idle setting unreadable (%r); not sleeping", exc)
                idle = 0.0
            wait = WATCH_MAX_SEC
            if idle > 0:
                remaining = self.last_use + idle - self._clock()
                if remaining <= 0:
                    self.maybe_sleep()
                else:
                    wait = min(wait, remaining)
            await self._sleep(max(wait, 1.0))

    def maybe_sleep(self) -> bool:
        """Start a sleep when TTS is awake and nothing is open. Synchronous, so
        it cannot race ``begin_gpu_work`` on the event loop."""
        if not self.synced or self.state != "awake" or self._busy():
            return False
        self.state = "sleeping"
        self._sleep_task = asyncio.create_task(self._run_sleep(), name="tts-sleep")
        return True

    async def _run_sleep(self, resume_id: str | None = None) -> None:
        outcome, owner, code = await self._drive("sleep", resume_id)
        if owner == ASLEEP_OWNER or code == "tts_asleep":
            self.state, self.last_error = "asleep", None
            logger.info("TTS is asleep; its GPU memory is free until the next use")
        else:
            # Refused or never dispatched: TTS kept running.
            self.state = "awake"
            self.last_error = f"sleep {outcome}{f' ({code})' if code else ''}"
            self.note_use()  # Don't retry every watcher tick; wait a full window.
            logger.info("TTS stayed awake: %s", self.last_error)

    # ── Wake on use ──────────────────────────────────────────────────────
    async def ensure_awake(self) -> None:
        """Before a real Moshi connection: wake TTS if needed and wait for
        Moshi's own listener. Raises :class:`TtsAsleep` if that fails."""
        if not self.synced and self.state == "awake":
            # Startup status still unknown: one shared read first. If llm-bawt
            # is still unreachable the connect proceeds (TTS may well be up)
            # and the next use or watcher tick reads again.
            await self._reconcile()
        if self.state == "awake":
            return
        if self._fail_fast_until is not None and self._clock() < self._fail_fast_until:
            # A wake just failed or timed out for another request: the
            # caller's connect retries must not each wait (or wake) again.
            raise TtsAsleep(
                f"TTS is not awake ({self.state}): {self.last_error or 'still waking'}"
            )
        if self._wake_task is None or self._wake_task.done():
            self._wake_task = asyncio.create_task(self._run_wake(), name="tts-wake")
        try:
            async with asyncio.timeout(self._wait_timeout_s):
                await asyncio.shield(self._wake_task)
        except TimeoutError:
            self._fail_fast_until = self._clock() + WAKE_RETRY_SEC
            raise TtsAsleep(
                f"TTS is still waking after {self._wait_timeout_s:.0f}s"
            ) from None
        # The wake task changes state while we await; pyright's narrowing
        # from the checks above doesn't know that.
        if self.state != "awake":  # pyright: ignore[reportUnnecessaryComparison]
            self._fail_fast_until = self._clock() + WAKE_RETRY_SEC
            raise TtsAsleep(f"TTS could not be woken: {self.last_error or self.state}")

    def request_wake(self) -> bool:
        """Start waking TTS without waiting for it (TASK-1678 slice 3): a
        reply spoken by the Pocket stand-in still wakes Moshi for the next
        one. Returns whether a wake is now underway. Synchronous, so it
        cannot race ``maybe_sleep`` on the event loop."""
        if self.state == "awake":
            return False
        if self._fail_fast_until is not None and self._clock() < self._fail_fast_until:
            return False  # A wake just failed; don't hammer llm-bawt.
        if self._wake_task is None or self._wake_task.done():
            self._wake_task = asyncio.create_task(self._run_wake(), name="tts-wake")
        return True

    async def _run_wake(self, resume_id: str | None = None) -> None:
        if self._sleep_task is not None and not self._sleep_task.done():
            await asyncio.shield(self._sleep_task)  # Finish the sleep, then wake.
        if self.state == "awake":
            return
        self.state = "waking"
        started = self._clock()
        outcome, owner, code = await self._drive("wake", resume_id)
        if code == "tts_not_asleep" or owner == "voice":
            if await self._await_ready():
                self.state, self.last_error = "awake", None
                logger.info("TTS woke in %.1fs", self._clock() - started)
            else:
                # Started but not listening: let real connects and probes see that.
                self.state = "awake"
                self.last_error = f"{self.NOT_LISTENING_PREFIX} {self._ready_timeout_s:.0f}s after wake"
                logger.warning("TTS wake: %s", self.last_error)
            self.note_use()
            return
        self.state = "asleep"
        # Background wakes (request_wake) have no caller to set this.
        self._fail_fast_until = self._clock() + WAKE_RETRY_SEC
        self.last_error = f"wake {outcome}{f' ({code})' if code else ''}"
        logger.warning("TTS wake failed: %s", self.last_error)

    async def _await_ready(self) -> bool:
        deadline = self._clock() + self._ready_timeout_s
        while self._clock() < deadline:
            if await self._ready():
                return True
            await self._sleep(self._poll_s)
        return False

    # ── llm-bawt route driver ────────────────────────────────────────────
    async def _drive(
        self, action: str, resume_id: str | None = None
    ) -> tuple[str, str | None, str | None]:
        """POST once, then read status until released or refused. Transport
        errors and held fences are retried with the same id, without deadline:
        the status read is what releases llm-bawt's fence. ``resume_id`` is a
        request an earlier backend already submitted: status reads only.

        Returns (outcome, owner, refusal code)."""
        request_id = resume_id or uuid.uuid4().hex
        started = resume_id is not None
        delay = self._poll_s
        while True:
            try:
                payload = await (
                    self._client.status(action, request_id)
                    if started
                    else self._client.start(action, request_id)
                )
            except RestartRefused as exc:
                return "refused", None, exc.code
            except RestartUnreachable as exc:
                logger.info("TTS %s: llm-bawt unreachable (%s); retrying", action, exc)
            else:
                started = True
                outcome = payload.get("outcome")
                owner = payload.get("owner")
                if outcome in ("released", "refused"):
                    return str(outcome), owner if isinstance(owner, str) else None, None
                if outcome == "held":
                    delay = min(delay * 2, POLL_MAX_SEC)
                    logger.info(
                        "TTS %s held (%s)",
                        action,
                        payload[PowerClient.record].get("reason"),
                    )
            await self._sleep(delay)

    # ── Status ───────────────────────────────────────────────────────────
    def status(self) -> dict:
        try:
            idle = self._idle_sec()
        except Exception:
            idle = 0.0
        return {
            "state": self.state,
            "idle_sleep_sec": idle,
            "idle_for_sec": round(self._clock() - self.last_use, 1),
            "last_error": self.last_error,
        }


_power: TtsPower | None = None


def get_tts_power() -> TtsPower:
    """The backend's TtsPower, bound to the voice-session registry."""
    global _power
    if _power is None:
        from bawthub.voice_sessions import voice_sessions

        _power = TtsPower(busy=voice_sessions.busy)
        voice_sessions.set_use_listener(_power.note_use)
    return _power
