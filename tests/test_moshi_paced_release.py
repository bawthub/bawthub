"""Paced Moshi audio must be released on time while the TTS socket is quiet."""

import asyncio
import time

import msgpack

from bawthub.constants import SAMPLE_RATE
from bawthub.tts.base_provider import TTSAudioChunk
from bawthub.tts.moshi_provider import MoshiTTSProvider


class _QuietSocket:
    """Sends a burst of audio frames, then goes silent until released."""

    def __init__(self, frames: list[bytes]):
        self._frames = list(frames)
        self.release = asyncio.Event()

    async def recv(self) -> bytes:
        if self._frames:
            return self._frames.pop(0)
        await self.release.wait()
        import websockets

        raise websockets.ConnectionClosedOK(None, None)

    async def close(self) -> None:
        return None


def test_due_audio_is_released_while_socket_is_quiet():
    frame = [0.0] * (SAMPLE_RATE // 10)  # 0.1 s per frame
    frames = [msgpack.packb({"type": "Audio", "pcm": frame}) for _ in range(5)]

    async def run() -> list[float]:
        provider = MoshiTTSProvider.__new__(MoshiTTSProvider)
        MoshiTTSProvider.__init__(provider, get_time=time.monotonic)
        sock = _QuietSocket(frames)
        provider.websocket = sock  # type: ignore[assignment]
        start = time.monotonic()
        stamps: list[float] = []

        async def consume() -> None:
            async for msg in provider:
                if isinstance(msg, TTSAudioChunk):
                    stamps.append(time.monotonic() - start)

        task = asyncio.create_task(consume())
        await asyncio.sleep(0.8)
        released_before_close = len(stamps)
        sock.release.set()
        await asyncio.wait_for(task, 2)
        assert released_before_close == 5, stamps
        return stamps

    stamps = asyncio.run(run())
    assert stamps[-1] < 0.7
