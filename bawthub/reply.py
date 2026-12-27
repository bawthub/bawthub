"""One reply of a call: what it has played and whether it is still going."""

from __future__ import annotations

import asyncio
from dataclasses import dataclass, field

import numpy as np

import bawthub.openai_realtime_api_events as ora
from bawthub.heard_cut import HeardTracker
from bawthub.stream_types import CloseStream

HandlerOutput = tuple[int, np.ndarray] | ora.ServerEvent | CloseStream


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
    # TASK-3473: another bot's finished words, only spoken here.
    scripted: str | None = None
    # TASK-4209: the caller's words this answers, until they go to the bot.
    unsent_words: str = ""
    # How long the chat was once the reply had its (empty) message in it.
    message_i: int = 0
    # First audio of the segment playing now; None until it is on the wire.
    audio_start: float | None = None
    # Estimated end of queued audio (playback is real time).
    audio_end: float | None = None
    # Input-clock time the audible segment began.
    audio_input_sec: float = 0.0
    heard: HeardTracker | None = None
    # Set once the answer has words (or is over): its voice connects then.
    answer_ready: asyncio.Event = field(default_factory=asyncio.Event)
    # TASK-3792: (call message or turn id, place in the chat). If the call ends
    # before the audio starts, chat voice speaks the reply instead.
    chat_ref: tuple[str, float] | None = None
    # TASK-4091: (text, place in the chat, id) this turn wrote before the
    # caller's words joined it, not heard yet: spoken just before the answer.
    lead_in: tuple[str, float, str] | None = None
    # TASK-4241: the first line of a bot this call was just moved to.
    opening: bool = False
    # TASK-4241: the call moves on after the words said so far.
    handed_off: asyncio.Event = field(default_factory=asyncio.Event)
    # Whether the answer's own words have begun.
    answering: bool = False
    over: bool = False
    cancelled: bool = False
