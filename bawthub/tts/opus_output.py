"""Speech on its way to a page or app, as one Ogg/Opus stream (TASK-4742).

sphn's writer has no quality setting: it sends about 27 kbps in Opus's phone-call
mode, which takes 3-4 dB off a voice between 5 and 8 kHz, the "s" and "sh" sounds.
"""

import struct

import numpy as np
from av import AudioFrame
from av.audio.codeccontext import AudioCodecContext
from av.codec import CodecContext

from bawthub.constants import SAMPLE_RATE

# Below 64 kbps Opus still codes the voice band the phone-call way.
BIT_RATE = 64_000
FRAME_MS = 40
FRAME_SAMPLES = SAMPLE_RATE * FRAME_MS // 1000
# Ogg counts Opus time at 48 kHz, whatever went in.
_GRANULE_PER_SAMPLE = 48_000 // SAMPLE_RATE
_SERIAL = 42
_HEAD = b"OpusHead" + struct.pack("<BBHIhB", 1, 1, 0, SAMPLE_RATE, 0, 0)
_TAGS = b"OpusTags" + struct.pack("<I", 7) + b"BawtHub" + struct.pack("<I", 0)


def _crc_entry(value: int) -> int:
    value <<= 24
    for _ in range(8):
        value = (value << 1) ^ (0x04C11DB7 if value & 0x80000000 else 0)
    return value & 0xFFFFFFFF


# Ogg's CRC-32 runs the opposite bit order to zlib's.
_CRC_TABLE = [_crc_entry(value) for value in range(256)]


def _crc(data: bytes) -> int:
    crc = 0
    for byte in data:
        crc = ((crc << 8) & 0xFFFFFFFF) ^ _CRC_TABLE[(crc >> 24) ^ byte]
    return crc


class OpusOutput:
    """Turns mono float PCM at SAMPLE_RATE into Ogg pages, one per 40 ms."""

    def __init__(self) -> None:
        self.restart()

    def restart(self) -> None:
        """Drop what is left of a reply that was cut, and begin a new stream.

        The next page carries the headers again, because the cut may have kept
        the first ones from the listener, whose decoder is silent without them
        (TASK-5068). A second set only resets that decoder.
        """
        encoder = CodecContext.create("libopus", "w")
        assert isinstance(encoder, AudioCodecContext)
        encoder.sample_rate = SAMPLE_RATE
        encoder.layout = "mono"
        encoder.format = "flt"
        encoder.bit_rate = BIT_RATE
        encoder.options = {"application": "audio", "frame_duration": str(FRAME_MS)}
        encoder.open()
        self._encoder = encoder
        self._waiting = np.zeros(0, dtype=np.float32)
        self._samples = 0
        self._pages = 0

    def append_pcm(self, pcm: np.ndarray) -> bytes:
        """The pages ``pcm`` completes. What is left over waits for the next call."""
        self._waiting = np.concatenate([self._waiting, pcm.astype(np.float32)])
        out = b""
        while len(self._waiting) >= FRAME_SAMPLES:
            samples = self._waiting[:FRAME_SAMPLES].reshape(1, -1)
            self._waiting = self._waiting[FRAME_SAMPLES:]
            frame = AudioFrame.from_ndarray(samples, format="flt", layout="mono")
            frame.sample_rate = SAMPLE_RATE
            frame.pts = self._samples
            self._samples += FRAME_SAMPLES
            for packet in self._encoder.encode(frame):
                if not self._pages:
                    out += self._page(_HEAD, 0) + self._page(_TAGS, 0)
                out += self._page(bytes(packet), self._samples * _GRANULE_PER_SAMPLE)
        return out

    def _page(self, body: bytes, granule: int) -> bytes:
        sizes = bytes([255] * (len(body) // 255) + [len(body) % 255])
        first = 0 if self._pages else 2
        start = b"OggS" + struct.pack("<BBqII", 0, first, granule, _SERIAL, self._pages)
        end = bytes([len(sizes)]) + sizes + body
        self._pages += 1
        return start + struct.pack("<I", _crc(start + bytes(4) + end)) + end
