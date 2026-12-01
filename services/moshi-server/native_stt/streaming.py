"""Translate Kyutai's streaming tokens and pause heads into the STT wire format."""

import math
from collections import deque
from collections.abc import Callable
from typing import Any

import numpy as np

SAMPLE_RATE = 24000
FRAME_SIZE = 1920
DELAY_SAMPLES = SAMPLE_RATE // 2
MAX_AUDIO_SAMPLES = FRAME_SIZE * 8
MAX_MARKERS = 32


class Stream:
    def __init__(self, step: Callable[[np.ndarray], tuple[str, list[float]]]):
        self.step = step
        self.pcm = np.zeros(0, dtype=np.float32)
        self.frame = 0
        self.received = 0
        self.markers: deque[tuple[int, int]] = deque()
        self.word = ""
        self.word_start = 0.0

    def _finish_word(self) -> list[dict]:
        if not self.word:
            return []
        result = {"type": "Word", "text": self.word, "start_time": self.word_start}
        self.word = ""
        return [result]

    def process(self, msg: Any) -> list[dict]:
        if not isinstance(msg, dict):
            raise ValueError("Expected a MessagePack map")
        if msg.get("type") == "Marker":
            marker = msg.get("id")
            if type(marker) is not int or len(self.markers) >= MAX_MARKERS:
                raise ValueError("Invalid marker or too many outstanding markers")
            self.markers.append((self.received + DELAY_SAMPLES, marker))
            return []
        samples = msg.get("pcm")
        if (
            msg.get("type") != "Audio"
            or not isinstance(samples, list)
            or len(samples) > MAX_AUDIO_SAMPLES
            or any(type(sample) not in (int, float) for sample in samples)
        ):
            raise ValueError("Expected a bounded Audio frame of PCM samples")
        pcm = np.asarray(samples, dtype=np.float32)
        if not np.isfinite(pcm).all():
            raise ValueError("PCM samples must be finite")
        self.received += len(pcm)
        data = np.concatenate((self.pcm, pcm))
        end = len(data) - len(data) % FRAME_SIZE
        self.pcm = data[end:].copy()
        events = []
        for i in range(0, end, FRAME_SIZE):
            piece, prs = self.step(data[i : i + FRAME_SIZE])
            self.frame += 1
            if len(prs) < 3 or any(
                not math.isfinite(p) or not 0 <= p <= 1 for p in prs
            ):
                raise ValueError("STT model did not produce valid pause scores")
            # Match upstream: the first pad closes a word regardless of VAD.
            # Also split consecutive words on SentencePiece's leading ▁.
            if not piece or piece.startswith("▁"):
                events.extend(self._finish_word())
            if piece:
                if not self.word:
                    self.word_start = max(
                        0.0, (self.frame * FRAME_SIZE - DELAY_SAMPLES) / SAMPLE_RATE
                    )
                self.word += piece.replace("▁", " ").strip()
            # Flush the pending word before the marker/step can complete a turn.
            while self.markers and self.markers[0][0] <= self.frame * FRAME_SIZE:
                _, marker = self.markers.popleft()
                events.extend(self._finish_word())
                events.append({"type": "Marker", "id": marker})
            events.append({"type": "Step", "step_idx": self.frame - 1, "prs": prs})
        return events
