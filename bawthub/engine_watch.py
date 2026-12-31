"""Is a Moshi engine still working, or only still answering (TASK-4894)?

When the graphics card is lost, moshi-server's model loop stops but its web
server lives on: ``/api/build_info`` stays 200 and new sockets are accepted
until the slots run out, so every check stayed green for hours while nothing
could be heard or said. Its own counters tell the difference: an engine with
work to do whose step counter no longer moves is stuck.

The check only reads ``/metrics``. It never opens a voice socket, so it can't
wake a sleeping engine or put load on the card. An engine without those metrics
(Whisper, Vosk, Pocket) is unknown, and unknown is never stuck.
"""

from __future__ import annotations

import time
from collections.abc import Callable, Mapping
from dataclasses import dataclass

import httpx

from bawthub.llm_client import sync_client

# Real speech steps many times a second; a model's slow first step fits in this.
STUCK_AFTER_SEC = 60.0
# moshi-server drops a connection that sends nothing for 120 s, noticed at its
# next 10 s ping. A slot held past that without a step was never let go.
QUIET_STUCK_AFTER_SEC = 180.0

Metrics = Mapping[str, float]


@dataclass(frozen=True)
class Sample:
    """One reading: the step counter, and whether steps are owed."""

    steps: float
    busy: bool
    connects: float


def parse_metrics(text: str) -> dict[str, float]:
    """Prometheus text to ``{name: value}``, summed over labels."""
    values: dict[str, float] = {}
    for line in text.splitlines():
        if not line or line.startswith("#"):
            continue
        name, _, value = line.rpartition(" ")
        try:
            number = float(value)
        except ValueError:
            continue
        name = name.split("{", 1)[0].strip()
        values[name] = values.get(name, 0.0) + number
    return values


def read_metrics(http_url: str) -> dict[str, float] | None:
    """Blocking. None when the server has no readable metrics."""
    try:
        with sync_client(2, follow_redirects=True) as client:
            response = client.get(http_url + "/metrics")
    except (httpx.HTTPError, httpx.InvalidURL):
        return None
    return parse_metrics(response.text) if response.status_code == 200 else None


def tts_sample(m: Metrics) -> Sample | None:
    """The TTS loop counts a step on every pass while any channel is open.

    The server lists a counter only once it is first used, so open channels
    without a step counter mean no step yet, not an unknown engine."""
    try:
        return Sample(m.get("py_total_steps", 0.0), m["py_open_channels"] > 0, 0.0)
    except KeyError:
        return None


def stt_sample(m: Metrics) -> Sample | None:
    """STT steps only on audio, and a muted call sends none. But each new
    connection starts with a second of silence, so one that causes no step
    means the engine has stopped. With no new connection, a quiet slot held
    longer than the server allows says the same (see ``EngineWatch.note``)."""
    try:
        return Sample(
            m.get("asr_model_step_duration_count", 0.0),
            m["asr_open_channels"] > 0,
            m["asr_connect"],
        )
    except KeyError:
        return None


class EngineWatch:
    """Remembers one engine's counters between health checks."""

    def __init__(
        self,
        sample: Callable[[Metrics], Sample | None],
        *,
        needs_new_connection: bool = False,
        clock: Callable[[], float] = time.monotonic,
    ) -> None:
        self._sample = sample
        self._needs_new_connection = needs_new_connection
        self._clock = clock
        self._last: Sample | None = None
        # When a slot was first seen in use with no step since.
        self._frozen_since: float | None = None
        # When steps were first seen owed without any happening since.
        self._owed_since: float | None = None
        self.stuck = False

    def reset(self) -> None:
        """Forget everything: asleep, unreachable or no metrics."""
        self._last, self.stuck = None, False
        self._frozen_since = self._owed_since = None

    def note(self, metrics: Metrics | None) -> bool:
        """Take one reading; returns whether the engine is stuck."""
        now = self._sample(metrics) if metrics is not None else None
        if now is None:
            self.reset()
            return False
        last = self._last
        if last is None or now.steps != last.steps or not now.busy:
            # Progress, a restart (counters back to 0) or nothing to do.
            self.reset()
            self._last = last = now
        if not now.busy:
            return False
        at = self._clock()
        if self._frozen_since is None:
            self._frozen_since = at
        # `last` is the reading at the last progress, so `connects` compares
        # with every connection made since then.
        if self._owed_since is None and (
            not self._needs_new_connection or now.connects > last.connects
        ):
            self._owed_since = at
        self.stuck = at - self._frozen_since >= QUIET_STUCK_AFTER_SEC or (
            self._owed_since is not None and at - self._owed_since >= STUCK_AFTER_SEC
        )
        return self.stuck


tts_watch = EngineWatch(tts_sample)
stt_watch = EngineWatch(stt_sample, needs_new_connection=True)

TTS_STUCK = "Speaking has stopped: the voice engine answers but makes no sound"
STT_STUCK = "Listening has stopped: the speech engine answers but hears nothing"
