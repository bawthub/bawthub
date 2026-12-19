"""Vosk adapter for the existing 24 kHz MessagePack speech stream.

Only finalized utterances are published as Words: revisable partials must
never become duplicate, irreversible chat words. TASK-3527: the live guess is
sent separately as a Partial (display only, replaced by the next Partial or
cleared by the finished Words). Vosk's own endpoint decides speech/pause.
"""

import audioop
import importlib
import json
import logging
from collections.abc import Callable
from pathlib import Path
from typing import Protocol

import numpy as np

MODEL_NAME = "vosk-model-small-en-us-0.15"
MODEL_SHA256 = "30f26242c4eb449f948e42cb302dd7a686cb29a3423a8367f99ff41780942498"
SAMPLE_RATE = 24000
FRAME_SAMPLES = 1920
MAX_AUDIO_SAMPLES = SAMPLE_RATE
# TASK-3016: on silence, room noise, clicks or breath the small model emits one
# lone word ("huh", "but", "here") at confidence 0.46-0.77 in measured runs.
# Real one-word answers ("yes", "no", "stop", "okay") score 0.83-1.0.
LONE_WORD_MIN_CONF = 0.8

logger = logging.getLogger(__name__)


class Recognizer(Protocol):
    def AcceptWaveform(self, data: bytes) -> bool: ...
    def Result(self) -> str: ...
    def PartialResult(self) -> str: ...
    def FinalResult(self) -> str: ...


class CpuRuntime:
    def __init__(self, model_path: Path):
        self.model_path = model_path
        self.model: object | None = None
        self.error: str | None = None

    def start(self) -> None:
        # Never let Vosk select/download a different model implicitly.
        vosk = importlib.import_module("vosk")
        self.model = vosk.Model(str(self.model_path))

    def session(self) -> "SpeechSession":
        vosk = importlib.import_module("vosk")

        if self.model is None:
            raise RuntimeError("CPU speech model is not ready")

        def factory() -> Recognizer:
            recognizer = vosk.KaldiRecognizer(self.model, 16000)
            recognizer.SetWords(True)
            return recognizer

        return SpeechSession(factory)


class SpeechSession:
    def __init__(self, factory: Callable[[], Recognizer]):
        self.factory = factory
        self.recognizer = factory()
        self.pending = np.empty(0, dtype=np.float32)
        self.resample_state = None
        self.samples = 0
        self.offset = 0.0
        self.steps = 0
        self.partial = ""

    def _words(self, result: str) -> list[dict]:
        words = json.loads(result).get("result", [])
        if len(words) == 1 and float(words[0].get("conf", 1.0)) < LONE_WORD_MIN_CONF:
            logger.info(
                "Dropped lone low-confidence word %r (conf %.2f)",
                words[0].get("word"),
                float(words[0]["conf"]),
            )
            return []
        return [
            {
                "type": "Word",
                "text": " " + word["word"],
                "start_time": self.offset + float(word["start"]),
            }
            for word in words
        ]

    def _frame(self, audio: np.ndarray) -> list[dict]:
        pcm = (np.clip(audio, -1.0, 1.0) * 32767).astype("<i2").tobytes()
        # Python 3.12's stateful resampler keeps chunk boundaries continuous.
        pcm, self.resample_state = audioop.ratecv(
            pcm, 2, 1, SAMPLE_RATE, 16000, self.resample_state
        )
        self.samples += audio.size
        messages = []
        if self.recognizer.AcceptWaveform(pcm):
            messages.extend(self._words(self.recognizer.Result()))
            speaking = False
            partial = ""
        else:
            partial = json.loads(self.recognizer.PartialResult()).get("partial") or ""
            speaking = bool(partial)
        if partial != self.partial:
            self.partial = partial
            messages.append({"type": "Partial", "text": partial})
        # SpeechToText advances its clock by 80 ms per Step, independently of
        # word emission. Its existing EMA/hysteresis handles this pause signal.
        steps = self.samples // FRAME_SAMPLES
        if steps > self.steps:
            self.steps = steps
            messages.append(
                {
                    "type": "Step",
                    "step_idx": self.steps,
                    "prs": [0.0, 0.0, 0.0 if speaking else 1.0],
                }
            )
        return messages

    def process(self, message: dict) -> list[dict]:
        match message:
            case {"type": "Audio", "pcm": pcm}:
                if not isinstance(pcm, list) or not 0 < len(pcm) <= MAX_AUDIO_SAMPLES:
                    raise ValueError("Audio must contain at most one second of PCM")
                audio = np.asarray(pcm, dtype=np.float32)
                if audio.ndim != 1 or not np.isfinite(audio).all():
                    raise ValueError("Audio must be finite mono PCM")
                self.pending = np.concatenate((self.pending, audio))
                messages = []
                while self.pending.size >= FRAME_SAMPLES:
                    frame, self.pending = (
                        self.pending[:FRAME_SAMPLES],
                        self.pending[FRAME_SAMPLES:],
                    )
                    messages.extend(self._frame(frame))
                return messages
            case {"type": "Marker", "id": marker_id} if type(marker_id) is int:
                # Consume every earlier sample and finalize the tail BEFORE
                # echoing the marker. Dictation may stop without any silence.
                messages = []
                if self.pending.size:
                    messages.extend(self._frame(self.pending))
                    self.pending = np.empty(0, dtype=np.float32)
                if self.partial:
                    self.partial = ""
                    messages.append({"type": "Partial", "text": ""})
                messages.extend(self._words(self.recognizer.FinalResult()))
                self.recognizer = self.factory()
                self.offset = self.samples / SAMPLE_RATE
                self.resample_state = None
                messages.append({"type": "Marker", "id": marker_id})
                return messages
            case _:
                raise ValueError("Expected Audio or Marker")
