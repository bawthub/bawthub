"""Waiting in line for a speech stream (TASK-3855).

A speech server such as Moshi serves a fixed number of streams. Replies read
aloud in chat and replies spoken on a call wait in the same line, so the one
that has waited longest gets the next free stream and none is dropped.
"""

from __future__ import annotations

import asyncio
import contextlib
import time
import weakref
from collections.abc import Callable
from typing import Any

from bawthub.exceptions import MissingServiceAtCapacity, MissingServiceUnavailable
from bawthub.tts.base_provider import BaseTTSProvider

SLOT_RETRY_S = 0.5

# One line per speech provider. An asyncio.Lock wakes its waiters in the order
# they came. Locks belong to one event loop, hence the outer key.
_LINES: weakref.WeakKeyDictionary[
    asyncio.AbstractEventLoop, dict[str | None, asyncio.Lock]
] = weakref.WeakKeyDictionary()


def _speech_line(template: Any) -> asyncio.Lock:
    lines = _LINES.setdefault(asyncio.get_running_loop(), {})
    return lines.setdefault(getattr(template, "provider_name", None), asyncio.Lock())


async def open_stream(
    template: Any,
    new_session: Callable[[], Any],
    *,
    server_down_s: float,
    on_wait: Callable[[], None] | None = None,
) -> tuple[Any, BaseTTSProvider]:
    """Open a speech session, waiting in line while the server is full.

    Cancel it to leave the line. A server that can't be used at all raises
    after ``server_down_s``; any other failure raises at once. ``on_wait`` is
    called once, when this session first has to wait.
    """
    down_since: float | None = None
    waiting = False

    def wait_begins() -> None:
        nonlocal waiting
        if not waiting:
            waiting = True
            if on_wait is not None:
                on_wait()

    while True:
        line = _speech_line(template)
        if line.locked():
            wait_begins()
        async with line:
            while True:
                session = new_session()
                try:
                    # Opens the moshi websocket, waits for Ready (~2-30ms).
                    return session, await session.__aenter__()
                except asyncio.CancelledError:
                    # Stopped halfway through opening: leave nothing open.
                    with contextlib.suppress(Exception):
                        await session.__aexit__(None, None, None)
                    raise
                except MissingServiceUnavailable:
                    now = time.monotonic()
                    down_since = now if down_since is None else down_since
                    if now - down_since >= server_down_s:
                        raise
                    break  # let the others in line find out too
                except MissingServiceAtCapacity:
                    down_since = None
                    wait_begins()
                await asyncio.sleep(SLOT_RETRY_S)
        await asyncio.sleep(SLOT_RETRY_S)
