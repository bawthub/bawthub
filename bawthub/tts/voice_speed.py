"""Speech speed: the one a page asks for its bot (TASK-4523), else the one saved
on a Moshi voice (TASK-3838), else the site's default (TASK-4962).

Moshi has no speed control, so its audio is time-stretched as it arrives:
faster or slower speech at the same pitch.
"""

from __future__ import annotations

import logging
from collections.abc import Mapping
from fractions import Fraction
from typing import Any, Sequence, cast

import av
import av.filter
import numpy as np

logger = logging.getLogger(__name__)


def asked_speech_rate(websocket: Any) -> float | None:
    """The bot's own speed in a chat voice URL (``bot_speed``); None follows
    the voice, as does anything that isn't a speed."""
    params = getattr(websocket, "query_params", None)
    try:
        rate = float(params.get("bot_speed", "") if isinstance(params, Mapping) else "")
    except ValueError:
        return None
    return rate if 0.5 <= rate <= 2.0 else None


def saved_voice_config(path: str | None) -> dict[str, Any]:
    """The saved Moshi settings for a voice file or mix path.

    When several saved voices share one recording, an enabled one counts
    first: the pickers name the recording after it too.
    """
    if not path:
        return {}
    from bawthub.tts.settings import get_store

    rows = [
        row
        for row in get_store().voices("moshi")
        if row.config.get("path_on_server") == path
    ]
    rows.sort(key=lambda row: not row.enabled)
    return rows[0].config if rows else {}


def default_speed() -> float:
    """The site's speed, for a bot and voice with none of their own."""
    from bawthub.tts.settings import PlaybackSettings, get_store

    return get_store().get(PlaybackSettings).speech_speed


def saved_speed(path: str | None) -> float:
    """The voice's saved speed, else the site's; normal speed when settings
    can't be read."""
    try:
        return float(saved_voice_config(path).get("speed") or default_speed())
    except Exception as exc:
        logger.warning("Voice speed unavailable for %r: %r", path, exc)
        return 1.0


class SpeedStretcher:
    """Streaming, pitch-preserving time-stretch of mono float PCM."""

    def __init__(self, speed: float, sample_rate: int):
        self._rate = sample_rate
        self._pts = 0
        graph = av.filter.Graph()
        self._source = graph.add_abuffer(
            format="fltp",
            sample_rate=sample_rate,
            layout="mono",
            time_base=Fraction(1, sample_rate),
        )
        tempo = graph.add("atempo", f"{speed:.4f}")
        self._sink = graph.add("abuffersink")
        self._source.link_to(tempo)
        tempo.link_to(self._sink)
        graph.configure()
        self._graph = graph  # the filters don't keep it alive

    def push(self, pcm: Sequence[float]) -> list[float]:
        """The stretched audio ready after ``pcm``; may be empty."""
        if not len(pcm):
            return []
        samples = np.asarray(pcm, dtype=np.float32).reshape(1, -1)
        frame = av.AudioFrame.from_ndarray(samples, format="fltp", layout="mono")
        frame.sample_rate = self._rate
        frame.time_base = Fraction(1, self._rate)
        frame.pts = self._pts
        self._pts += samples.shape[1]
        self._source.push(frame)
        return self._ready()

    def finish(self) -> list[float]:
        """The rest of the audio; nothing can be pushed after this."""
        self._source.push(cast(Any, None))  # end of stream
        return self._ready()

    def _ready(self) -> list[float]:
        out: list[float] = []
        while True:
            try:
                frame = cast(av.AudioFrame, self._sink.pull())
            except (BlockingIOError, EOFError):  # PyAV raises subclasses
                return out
            out.extend(frame.to_ndarray().reshape(-1).tolist())
