import asyncio


def get_time() -> float:
    return asyncio.get_event_loop().time()


class Stopwatch:
    def __init__(self, autostart: bool = True):
        self.start_time = get_time() if autostart else None
        self.end_time = None

    def start_if_not_started(self):
        if self.start_time is None:
            self.start_time = get_time()

    def stop(self) -> float | None:
        if self.start_time is None:
            return None

        if self.end_time is not None:
            return None  # Already stopped
        else:
            self.end_time = get_time()
            return self.end_time - self.start_time

    def time(self) -> float:
        if self.start_time is None:
            raise RuntimeError("Stopwatch not started")

        return get_time() - self.start_time

    @property
    def started(self) -> bool:
        return self.start_time is not None
