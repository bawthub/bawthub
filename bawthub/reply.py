"""One reply of a call: what it has played and whether it is still going."""

from __future__ import annotations

import asyncio
import uuid
from dataclasses import dataclass, field

import numpy as np

import bawthub.openai_realtime_api_events as ora
from bawthub.call_lines import ToldReply
from bawthub.carried_attachments import Typed
from bawthub.heard_cut import HeardTracker

HandlerOutput = tuple[int, np.ndarray] | ora.ServerEvent


@dataclass(eq=False)
class Reply:
    """The call keeps its latest reply, so a finished one stays readable.

    ``cancelled`` is set the moment an interruption takes the caller's side of
    the call away from it: nothing it writes afterwards is heard or shown.
    ``over`` is set when its turn ends, however it ends; until then no other
    reply can start.
    """

    # An interruption gives the call a new queue; this one stays the reply's.
    output_queue: asyncio.Queue[HandlerOutput]
    # TASK-3473: words no bot is asked for, only spoken here.
    scripted: str | None = None
    # TASK-4209: the caller's words this answers, until they go to the bot.
    unsent_words: str = ""
    # TASK-4902: which of them were typed, until the page hears what became of them.
    typed: list[Typed] = field(default_factory=list)
    # The chat message those words become.
    message_id: str = field(default_factory=lambda: str(uuid.uuid4()))
    # How long the chat was once the reply had its (empty) message in it.
    message_i: int = 0
    # First audio of the segment playing now; None until it is on the wire.
    audio_start: float | None = None
    # Estimated end of queued audio (playback is real time).
    audio_end: float | None = None
    # Input-clock time the audible segment began.
    audio_input_sec: float = 0.0
    heard: HeardTracker | None = None
    # TASK-4751: what is heard may be a short version, not the reply's own words,
    # so an interruption must not shorten the reply in the chat.
    keep_whole: bool = False
    # That short version, once there is one.
    told: ToldReply | None = None
    # ``scripted`` is Narrator's line for something the bot wrote earlier.
    retold: bool = False
    # The chat line its words already are, when the bot has no part in it (TASK-4746).
    line_id: str = ""
    # Set once the answer has words (or is over): its voice connects then.
    answer_ready: asyncio.Event = field(default_factory=asyncio.Event)
    # TASK-3792: (call message or turn id, place in the chat). If the call ends
    # before the audio starts, chat voice speaks the reply instead.
    chat_ref: tuple[str, float] | None = None
    # TASK-4807: a scripted reply to something the caller didn't ask for.
    unasked: bool = False
    # TASK-4091: (text, place in the chat, id) this turn wrote before the
    # caller's words joined it, not heard yet: spoken before the answer, or
    # already while it is still being worked on (TASK-4807).
    lead_in: tuple[str, float, str] | None = None
    # The ones this reply has begun to say, in order.
    leads: list[tuple[str, float, str]] = field(default_factory=list)
    # TASK-4241: the call moves on after the words said so far.
    handed_off: asyncio.Event = field(default_factory=asyncio.Event)
    # Whether the answer's own words have begun.
    answering: bool = False
    over: bool = False
    # When it was over (the call's playback clock): nobody has spoken since if that
    # is still when someone last did.
    over_at: float | None = None
    cancelled: bool = False

    def say_lead_in(self) -> str:
        """The text of ``lead_in``, which this reply now begins to say."""
        assert self.lead_in is not None
        self.leads.append(self.lead_in)
        self.lead_in = None
        return f"{self.leads[-1][0].rstrip()}\n\n"

    @property
    def answer_at(self) -> int:
        """Where the answer's own words start in what this reply says."""
        return sum(len(text.rstrip()) + 2 for text, _at, _id in self.leads)
