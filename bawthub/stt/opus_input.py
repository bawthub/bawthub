"""Call and dictation audio on the wire, shared by every audio socket.

Both the realtime voice call (`/v1/realtime`) and dictation
(`/v1/stt/dictate`, TASK-1003) receive Ogg/opus pages from the browser's
opus-recorder. Phone apps ask for `?format=pcm16` instead: raw little-endian
int16 mono at SAMPLE_RATE. This is the single place that converts either.
"""

import asyncio

import numpy as np
import sphn

from bawthub.constants import SAMPLE_RATE


def pcm16_to_float32(data: bytes) -> np.ndarray:
    usable = len(data) - (len(data) % 2)
    return np.frombuffer(data[:usable], dtype="<i2").astype(np.float32) / 32768.0


def float32_to_pcm16(audio: np.ndarray) -> bytes:
    return (np.clip(audio, -1.0, 1.0) * 32767.0).astype("<i2").tobytes()


class OpusInput:
    """Stateful Ogg/opus page decoder for one browser mic stream."""

    def __init__(self, sample_rate: int = SAMPLE_RATE) -> None:
        self._reader = sphn.OpusStreamReader(sample_rate)
        self._waiting_for_first_page = True

    async def decode(self, opus_bytes: bytes) -> np.ndarray | None:
        """Decode one Ogg page. Returns None while skipping pre-stream pages.

        The UI can replay stale pages from a previous connection on reconnect,
        so drop everything until the beginning-of-stream flag (header byte 5,
        bit 2) is seen; only then can the decoder initialise.
        """
        if self._waiting_for_first_page:
            if len(opus_bytes) <= 5 or not opus_bytes[5] & 2:
                return None
            self._waiting_for_first_page = False
        return await asyncio.to_thread(self._reader.append_bytes, opus_bytes)
