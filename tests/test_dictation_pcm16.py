"""TASK-3255: the Android app streams raw PCM16 to /v1/stt/dictate?format=pcm16."""

import struct

import numpy as np

from bawthub.stt.dictation_route import pcm16_to_float32


def test_pcm16_scales_to_float32():
    data = struct.pack("<3h", 0, 16384, -32768)
    out = pcm16_to_float32(data)
    assert out.dtype == np.float32
    assert out.tolist() == [0.0, 0.5, -1.0]


def test_pcm16_drops_a_trailing_odd_byte():
    assert pcm16_to_float32(struct.pack("<h", 100) + b"\x01").size == 1
