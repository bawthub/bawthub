import asyncio
import heapq
from dataclasses import dataclass, field
from typing import Callable, Iterable, TypeVar

T = TypeVar("T")


@dataclass(order=True)
class TimedItem[T]:
    time: float
    item: T = field(compare=False)

    def as_tuple(self) -> tuple[float, T]:
        return self.time, self.item


class RealtimeQueue[T]:
    """A data structure that accumulates timestamped items and releases them at the given times.

    Implemented as a heap, so it doesn't have to be FIFO.
    """

    def __init__(self, get_time: Callable[[], float] | None = None):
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

    def put(self, item: T, time: float):
        heapq.heappush(self.queue, TimedItem(time, item))

    def get_nowait(self) -> Iterable[tuple[float, T]]:
        if self.start_time is None:
            return None

        time_since_start = self.get_time() - self.start_time

        while self.queue and self.queue[0].time <= time_since_start:
            yield heapq.heappop(self.queue).as_tuple()

    def seconds_until_next(self) -> float | None:
        """Seconds until the earliest queued item is due, or None if idle."""
        if self.start_time is None or not self.queue:
            return None
        return max(0.0, self.queue[0].time - (self.get_time() - self.start_time))

    async def __aiter__(self):
        if self.start_time is None or not self.queue:
            return

        # The external clock may stop advancing (e.g. input audio stops
        # arriving while output is still queued). Never let elapsed time fall
        # behind the last item we already released after sleeping for it, so a
        # frozen clock costs the inter-item gap, not each item's full offset.
        released_until = 0.0
        while self.queue:
            time_since_start = max(self.get_time() - self.start_time, released_until)
            delta = self.queue[0].time - time_since_start

            if delta > 0:
                await asyncio.sleep(delta)

            released_until = max(released_until, self.queue[0].time)
            yield heapq.heappop(self.queue).as_tuple()

    def empty(self):
        return not self.queue
