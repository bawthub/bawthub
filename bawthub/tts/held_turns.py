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

from bawthub.tts.call_turns import BUBBLE_STEP, bubble_ref, take_release

# When something was written, comparable across everyone who reads it: its
# place in the event stream, (epoch milliseconds, sequence).
Position = tuple[float, int]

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


def _words(text: str) -> list[str]:
    return [word.lower() for word in _WORD.findall(text)]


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


def position_at(seconds: float) -> Position:
    return seconds * 1000, 0


def event_position(event: dict) -> Position:
    """Where ``event`` stands in the stream, however late it is handled. One
    that doesn't say stands where it was first asked about."""
    at = event.get("_at")
    if at is None:
        try:
            ms, _, seq = event["cursor"][1].partition("-")
            at = float(ms), int(seq or 0)
        except (KeyError, IndexError, TypeError, AttributeError, ValueError):
            at = position_at(time.time())
        event["_at"] = at
    return at


def ends_bubble(event: dict) -> bool:
    """Whether the bot's own tool starts here, ending its text bubble. A
    sub-agent's tool runs beside the bot's text and ends nothing."""
    return (
        event.get("_type") == "tool_event"
        and event.get("event") == "tool_start"
        and not event.get("parent_tool_use_id")
    )


@dataclasses.dataclass(eq=False)
class Handed:
    """What a call was given of a turn at once: a bubble, or all that was left."""

    start: int
    text: str
    # Where the part the caller didn't hear starts, once the call gave it back.
    left: int | None = None


@dataclasses.dataclass(eq=False)
class HeldTurn:
    # The turn_start event, replayed when chat voice takes the turn over.
    start: dict
    # Its place in the chat (epoch seconds), see call_turns.is_out_of_order.
    position: float
    # The call's message it answers: that call speaks it, until it releases it.
    call_ref: str | None = None
    # TASK-4807: it answers something said on a call.
    asked: bool = False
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
    # Where each block, and the end, stands in the event stream.
    written: dict[int, Position] = dataclasses.field(default_factory=dict)
    ended: Position | None = None
    end: int = 0
    # Where the text before the bot's latest tool ends: its bubbles up to there
    # are finished (TASK-4681).
    closed: int = 0
    # TASK-4963: the bubbles a call was given, by its name for them, how many
    # there have been, and where the last one ended.
    handed: dict[str, Handed] = dataclasses.field(default_factory=dict)
    handed_count: int = 0
    handed_to: int = 0
    # Connections that already took it, and the speech one of them opened.
    takers: list[Any] = dataclasses.field(default_factory=list)
    synth: Any = None
    # The last release: its ref, ``base`` before it, and the words the caller
    # had heard that aren't in the text so far (TASK-4301).
    freed_ref: str | None = None
    freed_base: int | None = None
    heard: list[str] = dataclasses.field(default_factory=list)
    # Where the user last sent something: only what was written after it is
    # still to be spoken (TASK-4930).
    cut_at: Position | None = None

    @property
    def turn_id(self) -> str:
        return self.start["turn_id"]

    @property
    def bubble_over(self) -> bool:
        return self.closed >= self.end

    def note(self, event: dict) -> None:
        """Keep a turn event's speech. Every open page reports the same ones."""
        if event.get("_type") == "turn_complete":
            self.complete = event
            if self.completed_at is None:  # every open page reports it
                self.completed_at = time.time()
                self.ended = event_position(event)
            self._skip_heard()
            self._skip_cut()
            return
        if ends_bubble(event):
            # Another page may have reported later text already.
            at = event_position(event)
            self.closed = max(
                self.closed,
                *(
                    offset + len(self.blocks[offset])
                    for offset, when in self.written.items()
                    if when <= at
                ),
                0,
            )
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
            self.written.setdefault(offset, event_position(event))
            self._skip_heard()
            self._skip_cut()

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
        self.handed.clear()
        self._restart()
        return missed

    def cut(self, at: Position) -> None:
        """The user sent something: what was written before ``at`` stays text,
        also what is noted here only later."""
        self.cut_at = at
        self.heard = []
        self.takers, self.synth = [], None  # its reader stopped too
        self._skip_cut()

    def _skip_cut(self) -> None:
        if self.cut_at is None:
            return
        if self.ended is not None and self.ended < self.cut_at:
            start = max(self.end, len(call_handoff_text(self.complete or {})))
        else:
            later = (at for at, when in self.written.items() if when > self.cut_at)
            start = min(later, default=self.end)
        if self.base is not None and start > self.base:
            self.base, self.heard = start, []

    def unspoken_text(self) -> str:
        base = self.base or 0
        return "".join(
            text[max(0, base - offset) :]
            for offset, text in sorted(self.blocks.items())
        )

    def for_call(self) -> str:
        """What a call can say now: the finished bubbles nobody has spoken, or all
        that is left once the turn is over."""
        base = self.base or 0
        if self.complete is not None:
            return call_handoff_text(self.complete)[base:]
        return "".join(
            text[max(0, base - offset) :]
            for offset, text in sorted(self.blocks.items())
            if offset < self.closed
        )

    def next_for_call(self) -> tuple[str, float]:
        """The name and the place in the chat of what a call is given next."""
        count = self.handed_count
        return (
            bubble_ref(self.turn_id, count),
            self.position + (BUBBLE_STEP if count else 0),
        )

    def hand_to_call(self) -> None:
        """A call took :meth:`for_call`: only what comes after it is left."""
        ref, self.position = self.next_for_call()
        text, start = self.for_call(), self.base or 0
        # What an ended call gave back went along with this.
        self.handed = {r: h for r, h in self.handed.items() if h.left is None}
        self.handed[ref] = Handed(start, text)
        self.handed_count += 1
        end = self.closed
        if self.complete is not None:
            end = max(self.end, start + len(text))
        self.base = self.handed_to = max(start, end)
        self.freed_ref = None
        self._restart(keep_text=True)

    def _take_back(self) -> None:
        """What a call was given and the caller didn't hear is unspoken again."""
        released = False
        for ref, handed in self.handed.items():
            release = take_release(ref)
            if release is None:
                continue
            released = True
            self.position = max(self.position, release.position)
            heard = _words(release.heard_text or "")
            skipped = skip_heard(handed.text, heard)[0]
            handed.left = handed.start + skipped if skipped < len(handed.text) else None
        if released:
            left = [h.left for h in self.handed.values() if h.left is not None]
            self.base = min([self.handed_to, *left])
            self._skip_cut()

    def _restart(self, *, keep_text: bool = False) -> None:
        self.takers, self.synth = [], None
        if not keep_text:
            self.blocks.clear()
            self.arrived.clear()
            self.written.clear()
            self.complete = self.completed_at = self.ended = None

    def free(self) -> bool:
        """Whether no call is answering its own message with this turn.

        A call that goes on after its line dropped releases a reply again, now
        knowing what the caller heard of it.
        """
        self._take_back()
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
            self.heard = _words(released.heard_text)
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
        self._skip_cut()
        return True


_HELD: collections.OrderedDict[tuple[str, str, str], HeldTurn] = (
    collections.OrderedDict()
)
# The user's messages that already cut this chat's held turns off.
_SENT: collections.deque[str] = collections.deque(maxlen=_MAX)
# Where the latest of them stands, by chat: a turn held only now is cut there too.
_CUT_AT: collections.OrderedDict[tuple[str, str], Position] = collections.OrderedDict()


def chat_key(user_id: str, bot_id: str) -> tuple[str, str]:
    # A page and the call itself may name one chat in different case.
    return user_id.strip().lower(), bot_id.strip().lower()


def hold(user_id: str, bot_id: str, turn: HeldTurn) -> HeldTurn:
    """Hold ``turn``; the first to see it wins, later ones get the same."""
    chat = chat_key(user_id, bot_id)
    held = _HELD.setdefault((*chat, turn.turn_id), turn)
    if held is turn:
        turn.cut_at = _CUT_AT.get(chat)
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


def cut_held(user_id: str, bot_id: str, message_id: str, at: Position) -> None:
    """The user's message was sent ``at``: nothing written before it is spoken any
    more (TASK-4930). Every open page reports the same message; the first counts."""
    if message_id:
        if message_id in _SENT:
            return
        _SENT.append(message_id)
    chat = chat_key(user_id, bot_id)
    at = _CUT_AT[chat] = max(at, _CUT_AT.get(chat, at))
    _CUT_AT.move_to_end(chat)
    while len(_CUT_AT) > _MAX:
        _CUT_AT.popitem(last=False)
    for turn in held_turns(user_id, bot_id):
        turn.cut(at)


def drop(user_id: str, bot_id: str, turn_id: str) -> None:
    _HELD.pop((*chat_key(user_id, bot_id), turn_id), None)
