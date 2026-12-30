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
import re
import time
from collections.abc import Iterator
from typing import Any

from bawthub.tts.call_turns import take_release

_MAX = 256
_WORD = re.compile(r"\w+")
# How far apart the same word may stand in what was written and what was said:
# list numbers, links and markdown differ between the two.
_WORDS_APART = 8


def call_handoff_text(event: dict) -> str:
    """What a call speaks for a finished reply it didn't start.

    TASK-3700: when llm-bawt sent scrubbed speech (``tts_text``), that is the
    answer even if empty (a code-only reply); raw ``response_text`` would
    read the code aloud. Raw text is only for events that carry no speech.
    """
    if event.get("tts_text") is not None or event.get("tts_scrubbed"):
        return event.get("tts_text") or ""
    return event.get("response_text") or ""


def skip_heard(text: str, heard: list[str]) -> tuple[int, list[str]]:
    """Where in ``text`` the words after ``heard`` start, and the heard words
    ``text`` is too short to have yet."""
    words = list(_WORD.finditer(text))
    said = [word.group().lower() for word in words]
    next_word = passed = 0
    while passed < len(heard) and next_word < len(said):
        near = said[next_word : next_word + _WORDS_APART]
        if heard[passed] in near:
            next_word += near.index(heard[passed]) + 1
        passed += 1
    if not next_word:
        return 0, heard[passed:]
    end = words[next_word - 1].end()
    while end < len(text) and not text[end].isspace():
        end += 1  # its punctuation
    return end, heard[passed:]


def ends_bubble(event: dict) -> bool:
    """Whether the bot's own tool starts here, ending its text bubble. A
    sub-agent's tool runs beside the bot's text and ends nothing."""
    return (
        event.get("_type") == "tool_event"
        and event.get("event") == "tool_start"
        and not event.get("parent_tool_use_id")
    )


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
    # The bot went on to a tool after its last text (TASK-4681).
    bubble_over: bool = False
    # Connections that already took it, and the speech one of them opened.
    takers: list[Any] = dataclasses.field(default_factory=list)
    synth: Any = None
    # The last release: its ref, ``base`` before it, and the words the caller
    # had heard that aren't in the text so far (TASK-4301).
    freed_ref: str | None = None
    freed_base: int | None = None
    heard: list[str] = dataclasses.field(default_factory=list)

    @property
    def turn_id(self) -> str:
        return self.start["turn_id"]

    def note(self, event: dict) -> None:
        """Keep a turn event's speech. Every open page reports the same ones."""
        if event.get("_type") == "turn_complete":
            self.complete = event
            if self.completed_at is None:  # every open page reports it
                self.completed_at = time.time()
            self._skip_heard()
            return
        if ends_bubble(event):
            self.bubble_over = True
        if event.get("_type") != "tts_delta":
            return
        self.bubble_over = False
        text, offset = event.get("delta") or "", event.get("tts_offset")
        if not text or type(offset) is not int or offset < 0:
            return  # the finished turn's full text covers it
        if self.base is None:
            self.base = offset
        self.end = max(self.end, offset + len(text))
        if offset + len(text) > self.base:
            self.blocks[offset] = text
            self.arrived.setdefault(offset, time.time())
            self._skip_heard()

    def _skip_heard(self) -> None:
        """Move past the words the caller heard, as far as they are written."""
        if not self.heard:
            return
        base = self.base or 0
        done = self.complete is not None
        text = (
            call_handoff_text(self.complete)[base:]
            if self.complete is not None
            else self.unspoken_text()
        )
        skipped, left = skip_heard(text, self.heard)
        self.heard = [] if done else left
        if skipped:
            self.base = base + skipped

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
        self.heard = []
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
        """Whether no call holds this turn any more.

        A call that goes on after its line dropped releases a reply again, now
        knowing what the caller heard of it.
        """
        ref = self.call_ref or self.freed_ref
        released = take_release(ref) if ref else None
        if released is None:
            return self.call_ref is None
        if self.call_ref is not None:
            self.freed_ref, self.freed_base = ref, self.base
            self.call_ref = None
        self.position = max(self.position, released.position)
        if released.heard_text is not None:
            if self.freed_base is not None or not self.blocks:
                self.base = self.freed_base
            self.heard = [w.lower() for w in _WORD.findall(released.heard_text)]
            self._skip_heard()
        elif released.heard_until is not None:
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


def chat_key(user_id: str, bot_id: str) -> tuple[str, str]:
    # A page and the call itself may name one chat in different case.
    return user_id.strip().lower(), bot_id.strip().lower()


def hold(user_id: str, bot_id: str, turn: HeldTurn) -> HeldTurn:
    """Hold ``turn``; the first to see it wins, later ones get the same."""
    held = _HELD.setdefault((*chat_key(user_id, bot_id), turn.turn_id), turn)
    while len(_HELD) > _MAX:
        _HELD.popitem(last=False)
    return held


def held_turn(user_id: str, bot_id: str, turn_id: Any) -> HeldTurn | None:
    return _HELD.get((*chat_key(user_id, bot_id), turn_id))


def held_turns(user_id: str, bot_id: str) -> Iterator[HeldTurn]:
    """This chat's held turns, in chat order."""
    chat = chat_key(user_id, bot_id)
    mine = [turn for key, turn in _HELD.items() if key[:2] == chat]
    return iter(sorted(mine, key=lambda turn: turn.position))


def drop(user_id: str, bot_id: str, turn_id: str) -> None:
    _HELD.pop((*chat_key(user_id, bot_id), turn_id), None)
