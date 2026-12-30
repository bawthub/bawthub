"""TASK-3867: attachments in the caller's message box go with their next words.

The page uploads what is in the box while the call runs and reports each item
here. The next message the caller sends takes every one that is ready, exactly
once, and once llm-bawt has it the page is told which went and empties the box. An item still
uploading is waited for briefly; one that isn't ready stays in the box and the
words go without it.

Process-local to one call socket: after a reconnect the page reports its box
again.
"""

import asyncio
from dataclasses import dataclass, field
from typing import Any

import bawthub.openai_realtime_api_events as ora

#: How long finished words wait for an upload that is still running.
UPLOAD_WAIT_S = 8.0
#: The box holds 10; anything past this is not from our composer.
MAX_ITEMS = 40


@dataclass
class Taken:
    """What one message carries, and what stayed behind."""

    items: list[ora.BawtHubAttachment] = field(default_factory=list)
    unsent: list[str] = field(default_factory=list)

    @property
    def ids(self) -> list[str]:
        return [i.attachment_id for i in self.items if i.attachment_id]

    @property
    def parts(self) -> list[dict[str, Any]]:
        # A private bot's attachments: never stored, whatever the page said.
        return [{**i.part, "no_store": True} for i in self.items if i.part]


class CallAttachments:
    def __init__(self, wait_s: float = UPLOAD_WAIT_S) -> None:
        self._items: dict[str, ora.BawtHubAttachment] = {}
        # Narrator can have more than one message out at once.
        self._out: set[str] = set()
        self._changed = asyncio.Event()
        # A stalled upload holds up one message, not every one after it.
        self._overdue: set[str] = set()
        self._wait_s = wait_s

    def __bool__(self) -> bool:
        return bool(self._items)

    def update(self, item: ora.BawtHubAttachment) -> None:
        if item.status == "removed":
            self._items.pop(item.key, None)
            self._out.discard(item.key)
        elif item.key in self._items or len(self._items) < MAX_ITEMS:
            self._items[item.key] = item
        self._overdue.discard(item.key)
        self._changed.set()

    def _uploading(self) -> bool:
        return any(
            i.status == "uploading" and i.key not in self._overdue
            for i in self._items.values()
        )

    async def take(self) -> Taken:
        """Hand over everything ready. Cancelled while waiting, nothing is taken."""
        if self._uploading():
            try:
                async with asyncio.timeout(self._wait_s):
                    while self._uploading():
                        self._changed.clear()
                        await self._changed.wait()
            except TimeoutError:
                self._overdue |= {
                    i.key for i in self._items.values() if i.status == "uploading"
                }
        ready = [i for i in self._items.values() if i.status == "ready"]
        for item in ready:
            del self._items[item.key]
        self._out |= {i.key for i in ready}
        return Taken(ready, list(self._items))

    def give_back(self, taken: Taken) -> None:
        """The message never got in: what is still in the box waits for the next."""
        back = {i.key: i for i in taken.items if i.key in self._out}
        self._items = back | self._items
        self.gone(taken)

    def gone(self, taken: Taken) -> None:
        """The message is no longer going out."""
        self._out -= {i.key for i in taken.items}

    @property
    def going_out(self) -> list[str]:
        """Taken by a message llm-bawt hasn't answered for yet."""
        return sorted(self._out)


def with_attachments(message: dict[str, Any], taken: Taken | None) -> dict[str, Any]:
    """The request's user message, shaped as the chat page's typed send shapes it."""
    if taken is None or not taken.items:
        return message
    out = dict(message)
    if taken.parts:
        out["content"] = [{"type": "text", "text": message["content"]}, *taken.parts]
    if taken.ids:
        out["attachment_ids"] = taken.ids
    return out
