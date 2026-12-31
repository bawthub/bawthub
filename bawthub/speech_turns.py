"""One spoken reply at a time on each computer (TASK-4109).

Inside a page the output queue (outputArbiter.ts) plays replies one after
another. Two windows on one computer, such as the desktop avatar showing one
bot and the browser showing another, each have their own queue, so they take
turns here, over the connection they already share (call_windows.py).

The unit is one bubble of a reply (TASK-4681). A window asks once a bubble has
sound to play, saying how long it has waited, and either asks for its next one
or says it has none when that has played out. A bubble already being read
finishes first, as in the page's own queue. Of those waiting, the avatar window
goes first, then the one that arrived first. Read-aloud is the user's own
press: it stops what is playing and goes next.
"""

import asyncio
import logging
import time
from dataclasses import dataclass, field
from typing import TYPE_CHECKING

if TYPE_CHECKING:
    from bawthub.call_windows import Page

logger = logging.getLogger(__name__)

# A window that dropped off while speaking keeps its turn this long: after a
# network blip it is still playing, and comes back within it (RETRY_MIN_MS in
# CallWindows.tsx). One that closed or crashed holds the others up no longer.
AWAY_S = 3.0
# A reply that just ended can still be ringing in a microphone, or be the
# wake phrase a speaker box is only now working out (TASK-4709).
ECHO_S = 2.0


@dataclass(eq=False)
class SpeechTurn:
    page: "Page"
    # The bubble of a reply. Two avatar views showing one bot read it together
    # (TASK-3573).
    reply: str
    # When it was ready to play, on this server's clock.
    since: float
    read_aloud: bool = False
    speaking: bool = False
    stopping: bool = False
    away: asyncio.TimerHandle | None = field(default=None, repr=False)


class SpeechTurns:
    def __init__(self) -> None:
        # At most one per page.
        self.turns: list[SpeechTurn] = []
        # When each user last had a reply finish, on this server's clock.
        self._ended: dict[str, float] = {}

    def heard_by(self, user_id: str) -> bool:
        """Whether a reply is sounding on one of the user's devices, or just was."""
        return time.monotonic() - self._ended.get(
            user_id, float("-inf")
        ) < ECHO_S or any(t.speaking and t.page.user_id == user_id for t in self.turns)

    def _of(self, page: "Page") -> SpeechTurn | None:
        return next((turn for turn in self.turns if turn.page is page), None)

    def ask(
        self,
        page: "Page",
        reply: str,
        read_aloud: bool = False,
        waited_s: float = 0.0,
    ) -> None:
        turn = self._of(page)
        if turn is None or turn.reply != reply:
            if turn is not None:
                self._remove(turn)
            since = time.monotonic() - waited_s
            self.turns.append(SpeechTurn(page, reply, since, read_aloud))
        elif turn.speaking:
            page.send({"type": "speak", "reply": reply})
        self._next()

    def done(self, page: "Page") -> None:
        turn = self._of(page)
        if turn is not None:
            self._remove(turn)
            self._next()

    def left(self, page: "Page") -> None:
        """The page's connection closed."""
        turn = self._of(page)
        if turn is None:
            return
        if not turn.speaking:
            self._remove(turn)
        elif turn.away is None:
            turn.away = asyncio.get_running_loop().call_later(AWAY_S, self.done, page)

    def back(self, page: "Page") -> None:
        """A page that dropped off is on a new connection."""
        for turn in self.turns:
            if turn.away is not None and turn.page.returns_as(page):
                turn.away.cancel()
                turn.away = None
                turn.page = page
                # Missed while it was away.
                if turn.stopping:
                    page.send({"type": "hush"})

    def _remove(self, turn: SpeechTurn) -> None:
        if turn.away is not None:
            turn.away.cancel()
        self.turns.remove(turn)
        if turn.speaking:
            self._ended[turn.page.user_id] = time.monotonic()

    def _next(self) -> None:
        waiting = [turn for turn in self.turns if not turn.speaking]
        waiting.sort(key=lambda t: (not t.read_aloud, not t.page.avatar, t.since))
        for turn in waiting:
            ahead = [
                other
                for other in self.turns
                if other.speaking
                and (other.reply != turn.reply or turn.read_aloud)
                and other.page.beside(turn.page)
            ]
            if not ahead:
                turn.speaking = True
                turn.page.send({"type": "speak", "reply": turn.reply})
                continue
            logger.info(
                "speech turns: %s on %s waits for %s on %s",
                turn.reply,
                turn.page.label,
                ahead[0].reply,
                ahead[0].page.label,
            )
            for other in ahead if turn.read_aloud else ():
                if not other.stopping:
                    other.stopping = True
                    other.page.send({"type": "hush"})
