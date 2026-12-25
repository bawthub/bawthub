"""Turns chat voice leaves to a live call, and takes back (TASK-3792).

While a call is open it is the only speaker: it speaks replies to its own
utterances and, when free, the other replies of that bot. A call can end with
some of them not started yet. Each such turn is held here, with its text so
far, so whoever is there next (chat voice, or a call opened meanwhile) can
speak it once, from its start.
"""

from __future__ import annotations

import collections
import dataclasses
import time
from collections.abc import Iterator
from typing import Any

from bawthub.tts.call_turns import take_release

_MAX = 256


@dataclasses.dataclass(eq=False)
class HeldTurn:
    # The turn_start event, replayed when chat voice takes the turn over.
    start: dict
    # Its place in the chat (epoch seconds), see call_turns.is_out_of_order.
    position: float
    # What a call must release before anyone else may speak this turn: the
    # call's message it answers, or the turn itself once handed to a call.
    call_ref: str | None = None
    # Call messages that joined it; every open page reports each one.
    joined: set[str] = dataclasses.field(default_factory=set)
    # Offset in the turn's speech where the unspoken reply starts; None until
    # the first block shows it (its beginning went by unseen).
    base: int | None = 0
    complete: dict | None = None
    blocks: dict[int, str] = dataclasses.field(default_factory=dict)
    # When each block arrived (epoch seconds), and when the turn finished.
    arrived: dict[int, float] = dataclasses.field(default_factory=dict)
    completed_at: float | None = None
    end: int = 0
    # Connections that already took it, and the speech one of them opened.
    takers: list[Any] = dataclasses.field(default_factory=list)
    synth: Any = None

    @property
    def turn_id(self) -> str:
        return self.start["turn_id"]

    def note(self, event: dict) -> None:
        """Keep a turn event's speech. Every open page reports the same ones."""
        if event.get("_type") == "turn_complete":
            self.complete = event
            if self.completed_at is None:  # every open page reports it
                self.completed_at = time.time()
            return
        if event.get("_type") != "tts_delta":
            return
        text, offset = event.get("delta") or "", event.get("tts_offset")
        if not text or type(offset) is not int or offset < 0:
            return  # the finished turn's full text covers it
        if self.base is None:
            self.base = offset
        self.end = max(self.end, offset + len(text))
        if offset + len(text) > self.base:
            self.blocks[offset] = text
            self.arrived.setdefault(offset, time.time())

    def steered(self, message_id: str) -> str:
        """A call utterance joined this turn: the call speaks what follows.

        Returns what the turn wrote before that and no one has spoken, as when
        the caller talked over the wait for it (TASK-4091).
        """
        if message_id in self.joined:
            return ""
        self.joined.add(message_id)
        unspoken = self.synth is None and self.free()
        missed = self.unspoken_text() if unspoken else ""
        self.call_ref = message_id
        self.base = None if self.base is None else self.end
        self._restart()
        return missed

    def unspoken_text(self) -> str:
        base = self.base or 0
        return "".join(
            text[max(0, base - offset) :]
            for offset, text in sorted(self.blocks.items())
        )

    def hand_to_call(self) -> None:
        self.call_ref = self.turn_id
        self._restart(keep_text=True)

    def _restart(self, *, keep_text: bool = False) -> None:
        self.takers, self.synth = [], None
        if not keep_text:
            self.blocks.clear()
            self.arrived.clear()
            self.complete = self.completed_at = None

    def free(self) -> bool:
        """Whether no call holds this turn any more."""
        if self.call_ref is None:
            return True
        released = take_release(self.call_ref)
        if released is None:
            return False
        self.call_ref = None
        self.position = max(self.position, released.position)
        if released.heard_until is not None:
            # The call spoke everything written up to then.
            self.base = min(
                (
                    at
                    for at, when in self.arrived.items()
                    if when > released.heard_until
                ),
                default=self.end,
            )
        return True


_HELD: collections.OrderedDict[tuple[str, str, str], HeldTurn] = (
    collections.OrderedDict()
)


def hold(user_id: str, bot_id: str, turn: HeldTurn) -> HeldTurn:
    """Hold ``turn``; the first page to see it wins, later ones get the same."""
    held = _HELD.setdefault((user_id, bot_id, turn.turn_id), turn)
    while len(_HELD) > _MAX:
        _HELD.popitem(last=False)
    return held


def held_turn(user_id: str, bot_id: str, turn_id: Any) -> HeldTurn | None:
    return _HELD.get((user_id, bot_id, turn_id))


def held_turns(user_id: str, bot_id: str) -> Iterator[HeldTurn]:
    """This chat's held turns, in chat order."""
    mine = [turn for key, turn in _HELD.items() if key[:2] == (user_id, bot_id)]
    return iter(sorted(mine, key=lambda turn: turn.position))


def drop(user_id: str, bot_id: str, turn_id: str) -> None:
    _HELD.pop((user_id, bot_id, turn_id), None)
