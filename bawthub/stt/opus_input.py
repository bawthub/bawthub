"""Browser mic opus → PCM decoding shared by every inbound-audio socket.

Both the realtime voice call (`/v1/realtime`) and dictation
(`/v1/stt/dictate`, TASK-1003) receive Ogg/opus pages from the browser's
opus-recorder. This is the single place that knows how to turn them into PCM.
"""

import asyncio

import numpy as np
import sphn

from bawthub.constants import SAMPLE_RATE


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
