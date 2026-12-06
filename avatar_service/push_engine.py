"""Conversation engine fed by the browser instead of a speech API.

BawtHub already produces the bot's speech and the browser decodes it. The
browser forwards that PCM over a WebRTC data channel:

- binary message: little-endian int16 mono PCM at 24 kHz (any length)
- text ``{"t": "interrupt"}``: the user barged in; drop buffered speech
- text ``{"t": "end"}``: the current utterance is complete

Segmenting follows the upstream Cartesia client: a segment opens on the first
chunk and closes when the buffered audio is expected to have drained, on
``end``, or on ``interrupt``.
"""

import asyncio
import json

from avaturn_live_streamer import constant
from avaturn_live_streamer.clocks import StreamClocks
from avaturn_live_streamer.event_bus import EventBus
from avaturn_live_streamer.events import (
    DiscardAvatarSpeechBuffer,
    SegmentChunkGenerated,
    SegmentGenerationCompleted,
    SegmentGenerationStarted,
    Shutdown,
)
from avaturn_live_streamer.management.types import SegmentId
from avaturn_live_streamer.speech.speech_buffer import SpeechBuffer

DRAIN_GRACE_SEC = 0.06
SAMPLE_RATE = constant.NATIVE_SPEECH_SAMPLE_RATE  # 24 kHz


class PushEngine:
    def __init__(self, session_id: str) -> None:
        self._session_id = session_id
        self._inbox: asyncio.Queue[bytes | str | None] = asyncio.Queue(maxsize=2000)
        self._turn = 0
        self._segment: SegmentId | None = None
        self._segment_audio = 0.0
        self._segment_start = 0.0
        self._drain: asyncio.TimerHandle | None = None
        self._bus: EventBus | None = None
        self.chunks_received = 0

    # Called from the data channel callback (same event loop).
    def feed(self, message: bytes | str) -> None:
        if self._inbox.full():
            return  # browser is far ahead of playback; drop rather than block
        self._inbox.put_nowait(message)

    def close(self) -> None:
        try:
            self._inbox.put_nowait(None)
        except asyncio.QueueFull:
            pass

    async def run(self, bus: EventBus, clocks: StreamClocks) -> None:
        _ = clocks
        self._bus = bus
        async with bus.subscribe(Shutdown) as sub:
            bus.ready()
            reader = asyncio.create_task(self._read_inbox())
            stopper = asyncio.create_task(sub.get_next())
            try:
                await asyncio.wait(
                    {reader, stopper}, return_when=asyncio.FIRST_COMPLETED
                )
            finally:
                self._cancel_drain()
                for t in (reader, stopper):
                    t.cancel()

    async def _read_inbox(self) -> None:
        while True:
            msg = await self._inbox.get()
            if msg is None:
                await self._close_segment()
                return
            if isinstance(msg, bytes):
                await self._on_pcm(msg)
                continue
            try:
                kind = json.loads(msg).get("t")
            except (ValueError, AttributeError):
                continue
            if kind == "interrupt":
                self._cancel_drain()
                await self._close_segment()
                await self._publish(DiscardAvatarSpeechBuffer())
            elif kind == "end":
                self._schedule_drain()

    async def _on_pcm(self, data: bytes) -> None:
        if len(data) < 2:
            return
        chunk = SpeechBuffer.from_bytes(data[: len(data) // 2 * 2], SAMPLE_RATE)
        self.chunks_received += 1
        if self._segment is None:
            self._turn += 1
            self._segment = SegmentId(f"bawthub-{self._session_id}-turn-{self._turn}")
            self._segment_audio = 0.0
            self._segment_start = asyncio.get_running_loop().time()
            await self._publish(SegmentGenerationStarted(segment_id=self._segment))
        self._segment_audio += float(chunk.duration)
        await self._publish(
            SegmentChunkGenerated(segment_id=self._segment, buffer=chunk)
        )
        self._schedule_drain()

    def _schedule_drain(self) -> None:
        if self._segment is None:
            return
        self._cancel_drain()
        loop = asyncio.get_running_loop()
        due = self._segment_start + self._segment_audio + DRAIN_GRACE_SEC
        segment = self._segment
        self._drain = loop.call_later(
            max(0.0, due - loop.time()),
            lambda: asyncio.ensure_future(self._drain_close(segment)),
        )

    def _cancel_drain(self) -> None:
        if self._drain is not None:
            self._drain.cancel()
            self._drain = None

    async def _drain_close(self, segment: SegmentId) -> None:
        if self._segment == segment:
            await self._close_segment()

    async def _close_segment(self) -> None:
        if self._segment is None:
            return
        segment, self._segment = self._segment, None
        await self._publish(SegmentGenerationCompleted(segment_id=segment))

    async def _publish(self, event: object) -> None:
        if self._bus is not None:
            await self._bus.publish(event)
