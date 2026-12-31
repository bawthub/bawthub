"""Whisper adapter for the existing 24 kHz MessagePack speech stream.

Whisper is not a streaming recognizer, so a streaming Silero VAD cuts the
audio into utterances and each one is transcribed once, when it ends. Like
the Vosk CPU adapter, only finalized words are published, followed in the
same batch by a pause Step, so the backend's existing final-only handling
(marker flush, empty-utterance guard) applies unchanged.

A ``Prompt`` message carries the bot's last reply. It becomes Whisper's
``initial_prompt``, which biases recognition toward names and terms the
user is likely to repeat back.
"""

import audioop
import threading
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Protocol

import numpy as np

# Renamed upstream from mobiuslabsgmbh; the pinned revision is unchanged.
MODEL_REPO = "dropbox-dash/faster-whisper-large-v3-turbo"
MODEL_REVISION = "0a363e9161cbc7ed1431c9597a8ceaf0c4f78fcf"
MODEL_NAME = "faster-whisper-large-v3-turbo"

INPUT_RATE = 24000
MODEL_RATE = 16000
# The backend advances its clock 80 ms per Step, independent of words.
FRAME_SAMPLES = 1920
MAX_AUDIO_SAMPLES = INPUT_RATE
VAD_WINDOW = 512
VAD_CONTEXT = 64

SPEECH_ON = 0.5
SPEECH_OFF = 0.35
# Silence that ends an utterance. Short enough that the transcript is ready
# well before the backend's own pause decision ends the turn.
END_SILENCE_SEC = 0.4
MIN_SPEECH_SEC = 0.25
PRE_ROLL_SEC = 0.3
# Whisper's window is 30 s; cut long monologues before it.
MAX_UTTERANCE_SEC = 28.0
MAX_PROMPT_CHARS = 800
# One-shot transcription (TASK-3252): one Whisper window of 24 kHz audio.
MAX_FINAL_SAMPLES = 30 * INPUT_RATE
# Same limits as cpu_stt_service/final_pass.py (the images share no code).
# Whisper sometimes loops on a word until it has written hundreds. Nobody talks
# faster than this, so a loop ends here while the caller still waits.
MAX_TOKENS_PER_SEC = 8
MAX_TOKENS_EXTRA = 10
# A re-read segment less certain than this is left out: the live words stay.
MIN_CONFIDENCE = 0.5


def max_tokens(audio: np.ndarray) -> int:
    return MAX_TOKENS_EXTRA + int(MAX_TOKENS_PER_SEC * audio.size / MODEL_RATE)


def resample_to_model_rate(audio: np.ndarray) -> np.ndarray:
    """A whole 24 kHz clip to Whisper's 16 kHz."""
    pcm = (np.clip(audio, -1.0, 1.0) * 32767).astype("<i2").tobytes()
    pcm, _ = audioop.ratecv(pcm, 2, 1, INPUT_RATE, MODEL_RATE, None)
    return np.frombuffer(pcm, dtype="<i2").astype(np.float32) / 32768.0


@dataclass
class Segment:
    start: float
    text: str


class Transcriber(Protocol):
    def __call__(self, audio: np.ndarray, prompt: str | None) -> list[Segment]: ...


class Vad(Protocol):
    def __call__(self, window: np.ndarray) -> float: ...


class SileroStream:
    """Stateful Silero VAD over consecutive 512-sample 16 kHz windows."""

    def __init__(self, session: Any):
        self.session = session
        self.h = np.zeros((1, 1, 128), dtype=np.float32)
        self.c = np.zeros((1, 1, 128), dtype=np.float32)
        self.context = np.zeros(VAD_CONTEXT, dtype=np.float32)

    def __call__(self, window: np.ndarray) -> float:
        batch = np.concatenate((self.context, window))[None]
        output, self.h, self.c = self.session.run(
            None, {"input": batch, "h": self.h, "c": self.c}
        )
        self.context = window[-VAD_CONTEXT:]
        return float(np.ravel(output)[0])


class WhisperRuntime:
    """One shared GPU model; transcriptions are serialized across sessions."""

    def __init__(self, model_path: Path, device: str = "cuda"):
        self.model_path = model_path
        self.device = device
        self.model: Any = None
        self.vad_session: Any = None
        self.error: str | None = None
        self._lock = threading.Lock()

    def start(self) -> None:
        from faster_whisper import WhisperModel
        from faster_whisper.vad import get_vad_model

        compute_type = "float16" if self.device == "cuda" else "int8"
        self.model = WhisperModel(
            str(self.model_path),
            device=self.device,
            compute_type=compute_type,
            local_files_only=True,
        )
        self.vad_session = get_vad_model().session
        # Load CUDA kernels now, not on the first user's utterance. Warm the
        # final pass's own path (prompt + word timestamps): silence decodes no
        # words, which skips alignment and left the first real call over the
        # caller's 2 s budget, so feed audible noise instead.
        noise = np.random.default_rng(0).standard_normal(2 * MODEL_RATE) * 0.1
        self.transcribe(np.zeros(MODEL_RATE, dtype=np.float32), None)
        self.transcribe_words(noise.astype(np.float32), "Hello there.")

    def transcribe(self, audio: np.ndarray, prompt: str | None) -> list[Segment]:
        with self._lock:
            segments, _ = self.model.transcribe(
                audio,
                language="en",
                beam_size=1,
                vad_filter=False,
                condition_on_previous_text=False,
                initial_prompt=prompt or None,
                max_new_tokens=max_tokens(audio),
            )
            return [Segment(s.start, s.text) for s in segments]

    def transcribe_words(self, audio: np.ndarray, prompt: str | None) -> list[dict]:
        """One finished utterance at 16 kHz, with per-word times (TASK-3252).

        The call path's second pass: the live recognizer shows words as they
        are spoken, then this re-reads the whole utterance with the names the
        caller is likely to say in ``prompt``.
        """
        with self._lock:
            segments, _ = self.model.transcribe(
                audio,
                language="en",
                beam_size=1,
                vad_filter=False,
                condition_on_previous_text=False,
                initial_prompt=prompt or None,
                word_timestamps=True,
                # TASK-5007: an unclear short clip was retried at five higher
                # temperatures, past the call's 2 s limit, and blocked the next.
                temperature=0.0,
                max_new_tokens=max_tokens(audio),
            )
            return [
                {"text": w.word.strip(), "start": float(w.start), "end": float(w.end)}
                for s in segments
                if s.words
                and sum(w.probability for w in s.words) / len(s.words) >= MIN_CONFIDENCE
                for w in s.words
                if w.word.strip()
            ]

    def session(self) -> "SpeechSession":
        if self.model is None or self.vad_session is None:
            raise RuntimeError("Whisper model is not ready")
        return SpeechSession(self.transcribe, SileroStream(self.vad_session))


class SpeechSession:
    def __init__(self, transcribe: Transcriber, vad: Vad):
        self.transcribe = transcribe
        self.vad = vad
        self.prompt: str | None = None
        self.pending = np.empty(0, dtype=np.float32)
        self.resample_state = None
        self.vad_pending = np.empty(0, dtype=np.float32)
        # 16 kHz samples seen so far: the stream clock for word timestamps.
        self.position = 0
        self.steps = 0
        self.samples = 0
        self.pre_roll: list[np.ndarray] = []
        self.utterance: list[np.ndarray] | None = None
        self.utterance_start = 0
        self.speech_samples = 0
        self.silence_samples = 0

    # -- audio ----------------------------------------------------------
    def _to_model_rate(self, audio: np.ndarray) -> np.ndarray:
        pcm = (np.clip(audio, -1.0, 1.0) * 32767).astype("<i2").tobytes()
        # Python 3.12's stateful resampler keeps chunk boundaries continuous.
        pcm, self.resample_state = audioop.ratecv(
            pcm, 2, 1, INPUT_RATE, MODEL_RATE, self.resample_state
        )
        return np.frombuffer(pcm, dtype="<i2").astype(np.float32) / 32768.0

    def _window(self, window: np.ndarray) -> list[dict]:
        probability = self.vad(window)
        start = self.position
        self.position += window.size
        if self.utterance is None:
            self.pre_roll.append(window)
            keep = int(PRE_ROLL_SEC * MODEL_RATE / VAD_WINDOW) + 1
            del self.pre_roll[:-keep]
            if probability >= SPEECH_ON:
                self.utterance = list(self.pre_roll)
                self.utterance_start = (
                    start + window.size - sum(w.size for w in self.pre_roll)
                )
                self.pre_roll = []
                self.speech_samples = window.size
                self.silence_samples = 0
            return []
        self.utterance.append(window)
        if probability >= SPEECH_OFF:
            self.speech_samples += window.size
            self.silence_samples = 0
        else:
            self.silence_samples += window.size
        length = sum(w.size for w in self.utterance)
        if (
            self.silence_samples >= END_SILENCE_SEC * MODEL_RATE
            or length >= MAX_UTTERANCE_SEC * MODEL_RATE
        ):
            return self._finish()
        return []

    def _finish(self) -> list[dict]:
        """Transcribe the open utterance, if any, and close it."""
        utterance, self.utterance = self.utterance, None
        speech = self.speech_samples
        self.speech_samples = self.silence_samples = 0
        if not utterance or speech < MIN_SPEECH_SEC * MODEL_RATE:
            return []
        audio = np.concatenate(utterance)
        offset = self.utterance_start / MODEL_RATE
        words = []
        for segment in self.transcribe(audio, self.prompt):
            for word in segment.text.split():
                words.append(
                    {
                        "type": "Word",
                        "text": " " + word,
                        "start_time": offset + float(segment.start),
                    }
                )
        return words

    def _frame(self, audio: np.ndarray) -> list[dict]:
        self.vad_pending = np.concatenate(
            (self.vad_pending, self._to_model_rate(audio))
        )
        messages: list[dict] = []
        while self.vad_pending.size >= VAD_WINDOW:
            window = self.vad_pending[:VAD_WINDOW]
            self.vad_pending = self.vad_pending[VAD_WINDOW:]
            messages.extend(self._window(window))
        self.samples += audio.size
        steps = self.samples // FRAME_SAMPLES
        if steps > self.steps:
            self.steps = steps
            speaking = self.utterance is not None
            messages.append(
                {
                    "type": "Step",
                    "step_idx": self.steps,
                    "prs": [0.0, 0.0, 0.0 if speaking else 1.0],
                }
            )
        return messages

    # -- protocol -------------------------------------------------------
    def process(self, message: dict) -> list[dict]:
        match message:
            case {"type": "Audio", "pcm": pcm}:
                if not isinstance(pcm, list) or not 0 < len(pcm) <= MAX_AUDIO_SAMPLES:
                    raise ValueError("Audio must contain at most one second of PCM")
                audio = np.asarray(pcm, dtype=np.float32)
                if audio.ndim != 1 or not np.isfinite(audio).all():
                    raise ValueError("Audio must be finite mono PCM")
                self.pending = np.concatenate((self.pending, audio))
                messages: list[dict] = []
                while self.pending.size >= FRAME_SAMPLES:
                    frame = self.pending[:FRAME_SAMPLES]
                    self.pending = self.pending[FRAME_SAMPLES:]
                    messages.extend(self._frame(frame))
                return messages
            case {"type": "Marker", "id": marker_id} if type(marker_id) is int:
                # Consume every earlier sample and finalize the open utterance
                # BEFORE echoing the marker: dictation may stop mid-speech.
                messages = []
                if self.pending.size:
                    messages.extend(self._frame(self.pending))
                    self.pending = np.empty(0, dtype=np.float32)
                messages.extend(self._finish())
                messages.append({"type": "Marker", "id": marker_id})
                return messages
            case {"type": "Prompt", "text": text} if isinstance(text, str):
                text = " ".join(text.split())[-MAX_PROMPT_CHARS:]
                self.prompt = text or None
                return []
            case _:
                raise ValueError("Expected Audio, Marker or Prompt")
