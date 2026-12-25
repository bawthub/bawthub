import asyncio
import heapq
from dataclasses import dataclass, field
from typing import AsyncIterator, Callable, Iterable, TypeVar

from bawthub.constants import FRAME_TIME_SEC
from bawthub.tts.base_provider import TTSMessage, TTSProviderError

T = TypeVar("T")

# How far ahead of its playback time speech is released, unless the session asks
# for another lead. Too little stutters.
DEFAULT_LEAD_S = FRAME_TIME_SEC * 4
# TASK-4083: a call's lead. Until it is played this audio waits on the caller's
# phone, so a mobile connection can stall this long without a gap in the voice.
# Speech is made several times faster than it plays, so the lead costs no delay.
CALL_LEAD_S = 5.0


@dataclass(order=True)
class TimedItem[T]:
    time: float
    item: T = field(compare=False)

    def as_tuple(self) -> tuple[float, T]:
        return self.time, self.item


class RealtimeQueue[T]:
    """A data structure that accumulates timestamped items and releases them ``lead_s`` before the given times.

    Implemented as a heap, so it doesn't have to be FIFO.
    """

    def __init__(
        self,
        get_time: Callable[[], float] | None = None,
        lead_s: float = 0.0,
    ):
        self.lead_s = lead_s
        self.queue: list[TimedItem] = []
        self.start_time: float | None = None

        if get_time is None:
            self.get_time = lambda: asyncio.get_event_loop().time()
        else:
            # Use an external time function to support use cases where "real time"
            # means something different
            self.get_time = get_time

    def start_if_not_started(self):
        if self.start_time is None:
            self.start_time = self.get_time()

    def _elapsed(self, start_time: float) -> float:
        return self.get_time() - start_time + self.lead_s

    def put(self, item: T, time: float):
        heapq.heappush(self.queue, TimedItem(time, item))

    def get_nowait(self) -> Iterable[tuple[float, T]]:
        if self.start_time is None:
            return None

        time_since_start = self._elapsed(self.start_time)

        while self.queue and self.queue[0].time <= time_since_start:
            yield heapq.heappop(self.queue).as_tuple()

    def seconds_until_next(self) -> float | None:
        """Seconds until the earliest queued item is due, or None if idle."""
        if self.start_time is None or not self.queue:
            return None
        return max(0.0, self.queue[0].time - self._elapsed(self.start_time))

    async def __aiter__(self):
        if self.start_time is None or not self.queue:
            return

        # The external clock may stop advancing (e.g. input audio stops
        # arriving while output is still queued). Never let elapsed time fall
        # behind the last item we already released after sleeping for it, so a
        # frozen clock costs the inter-item gap, not each item's full offset.
        released_until = 0.0
        while self.queue:
            time_since_start = max(self._elapsed(self.start_time), released_until)
            delta = self.queue[0].time - time_since_start

            if delta > 0:
                await asyncio.sleep(delta)

            released_until = max(released_until, self.queue[0].time)
            yield heapq.heappop(self.queue).as_tuple()

    def empty(self):
        return not self.queue


class PacedOutput:
    """What a cloud engine sent, released at playback pace.

    An engine can deliver a whole sentence in milliseconds. Messages wait here
    under their audio time and come out ``lead_s`` before it; with
    ``paced=False`` they come out as they arrive. Use on one event loop only.
    """

    def __init__(
        self,
        *,
        paced: bool,
        get_time: Callable[[], float] | None = None,
        lead_s: float = DEFAULT_LEAD_S,
    ):
        self._paced = paced
        self._queue: RealtimeQueue[TTSMessage] = RealtimeQueue(
            get_time=get_time, lead_s=lead_s
        )
        self._changed = asyncio.Event()
        self.finished = False
        self._error: str | None = None

    def put(self, message: TTSMessage, audio_time_s: float) -> None:
        self._queue.start_if_not_started()
        self._queue.put(message, audio_time_s)
        self._changed.set()

    def finish(self, error: str | None = None) -> None:
        """Nothing more is coming. An error is raised after what already came."""
        if self._error is None:
            self._error = error
        self.finished = True
        self._changed.set()

    async def __aiter__(self) -> AsyncIterator[TTSMessage]:
        while True:
            self._changed.clear()
            if self._paced:
                due = [message for _, message in self._queue.get_nowait()]
            else:
                due = [
                    heapq.heappop(self._queue.queue).item for _ in self._queue.queue[:]
                ]
            for message in due:
                yield message
            if due:
                continue  # more may have come due while these were consumed
            if self.finished and self._queue.empty():
                if self._error is not None:
                    raise TTSProviderError(self._error)
                return
            try:
                async with asyncio.timeout(self._queue.seconds_until_next()):
                    await self._changed.wait()
            except TimeoutError:
                pass
