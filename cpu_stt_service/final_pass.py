"""TASK-3527: Whisper re-read of finished speech on CPU.

Vosk shows words while the caller talks but garbles many of them. When an
utterance ends, the backend's final pass (``bawthub/stt_final_pass.py``)
posts the whole clip to ``/api/transcribe``; this answers it on the CPU with
faster-whisper (int8), the same contract as the GPU Whisper service.

A re-read takes as long for "yes" as for a long sentence, because Whisper always
reads a 30 s window, and the caller waits for it. ``small.en`` makes the fewest
errors, but on a slow CPU it takes about 4 s, which is when the backend gives up
and all of the wait was for nothing (TASK-4502). So ``base.en`` loads first and is
timed, and ``small.en`` replaces it only where it is fast enough. On 73 read
sentences Vosk got 14% of words wrong, ``base.en`` 10% and ``small.en`` 5%.

The model is optional: a failed download or load leaves the live Vosk words
working and the route answering 503, which the backend treats as "keep the
live words". Weights are fetched on first start at a pinned revision, each
file checked for size and SHA-256, and published by rename with a marker.
"""

from __future__ import annotations

import audioop
import hashlib
import shutil
import tempfile
import threading
import time
import urllib.request
from dataclasses import dataclass
from pathlib import Path
from typing import Any

import numpy as np


@dataclass(frozen=True)
class FinalModel:
    name: str
    revision: str
    # (sha256, size) at ``revision``.
    files: dict[str, tuple[str, int]]


_TOKENIZER_FILES = {
    "tokenizer.json": (
        "929c5252409436dce1b38a75d1abbcb5e132d170d8e324e4e04ed915fa2d22df",
        2128466,
    ),
    "vocabulary.txt": (
        "ff77588746d3a2595d32ab5b69ffd7b95ce2441ac57533cb66fc3eb575a115cf",
        422309,
    ),
}
BASE = FinalModel(
    "faster-whisper-base.en",
    "3d3d5dee26484f91867d81cb899cfcf72b96be6c",
    {
        "config.json": (
            "f3bc3821e9fc76a27bae538e11ae5b677dcdd352b4600429ce7951d398569aeb",
            2227,
        ),
        "model.bin": (
            "2a166925539a16005f14ff328359f9b9adb9dc4fb631bb3b227526862e93e2ef",
            145216508,
        ),
        **_TOKENIZER_FILES,
    },
)
SMALL = FinalModel(
    "faster-whisper-small.en",
    "d1d751a5f8271d482d14ca55d9e2deeebbae577f",
    {
        "config.json": (
            "666a9605530ac1f61fa8177f3702b4dacec9966749e42610839fcc32661d5fae",
            2657,
        ),
        "model.bin": (
            "62b2a45b05ee59acb4a5341b33ee35e041395d378d418a18acfe4c9e768ee37a",
            483545366,
        ),
        **_TOKENIZER_FILES,
    },
)
# Seconds ``base.en`` may take over one window for ``small.en`` to be used. Measured:
# 0.30 s where small.en re-reads a sentence in 1.5 s, 0.49 s where it takes 3.7-4.3 s.
SMALL_MAX_WINDOW_SEC = 0.35
MARKER = ".verified-revision"
STAGING_PREFIX = ".whisper-"

INPUT_RATE = 24000
MODEL_RATE = 16000
# One Whisper window of 24 kHz audio.
MAX_FINAL_SAMPLES = 30 * INPUT_RATE
MAX_PROMPT_CHARS = 800
# Whisper sometimes loops on a word until it has written hundreds. Nobody talks
# faster than this, so a loop ends here while the caller still waits.
MAX_TOKENS_PER_SEC = 8
MAX_TOKENS_EXTRA = 10
# Whisper writes stock phrases over silence ("Thank you for watching") and is unsure
# of them. A less certain segment is left out, which keeps the live words there: on
# 73 read sentences ``base.en`` went from 19% of words wrong to 10%.
MIN_CONFIDENCE = 0.5


class FinalModelError(RuntimeError):
    pass


def _fetch_file(model: FinalModel, rel: str, target: Path) -> None:
    expected_sha, expected_size = model.files[rel]
    url = f"https://huggingface.co/Systran/{model.name}/resolve/{model.revision}/{rel}"
    digest, total = hashlib.sha256(), 0
    try:
        with (
            urllib.request.urlopen(url, timeout=60) as response,
            target.open("wb") as out,
        ):
            while chunk := response.read(1024 * 1024):
                total += len(chunk)
                if total > expected_size:
                    raise FinalModelError(f"Whisper file {rel} exceeds its pinned size")
                digest.update(chunk)
                out.write(chunk)
    except OSError as exc:  # URLError, timeouts, resets, disk full
        raise FinalModelError(
            f"Could not download Whisper file {rel} from huggingface.co: {exc}"
        ) from exc
    if total != expected_size or digest.hexdigest() != expected_sha:
        raise FinalModelError(
            f"Downloaded Whisper file {rel} does not match the pinned SHA-256"
        )


def verify(model: FinalModel, destination: Path) -> Path:
    marker = destination / MARKER
    if not marker.is_file() or marker.read_text().strip() != model.revision:
        raise FinalModelError(
            f"{destination} is not a verified {model.name} download; "
            "remove it to download the pinned model again"
        )
    wrong = [
        rel
        for rel, (_sha, size) in model.files.items()
        if not (destination / rel).is_file()
        or (destination / rel).stat().st_size != size
    ]
    if wrong:
        raise FinalModelError(f"Whisper model cache is incomplete or altered: {wrong}")
    return destination


def ensure_model(model: FinalModel, destination: Path) -> Path:
    """Return a verified model directory, downloading it on first use."""
    if destination.exists():
        return verify(model, destination)
    destination.parent.mkdir(parents=True, exist_ok=True)
    # A download killed mid-way never reaches the finally below; one worker
    # owns each model volume, so leftovers are stale.
    for stale in destination.parent.glob(STAGING_PREFIX + "*"):
        shutil.rmtree(stale, ignore_errors=True)
    tmp = Path(tempfile.mkdtemp(prefix=STAGING_PREFIX, dir=destination.parent))
    try:
        staged = tmp / "model"
        staged.mkdir()
        for rel in model.files:
            _fetch_file(model, rel, staged / rel)
        (staged / MARKER).write_text(model.revision)
        try:
            staged.rename(destination)
        except OSError:
            return verify(model, destination)
        return destination
    finally:
        shutil.rmtree(tmp, ignore_errors=True)


def resample_to_model_rate(audio: np.ndarray) -> np.ndarray:
    """A whole 24 kHz clip to Whisper's 16 kHz."""
    pcm = (np.clip(audio, -1.0, 1.0) * 32767).astype("<i2").tobytes()
    pcm, _ = audioop.ratecv(pcm, 2, 1, INPUT_RATE, MODEL_RATE, None)
    return np.frombuffer(pcm, dtype="<i2").astype(np.float32) / 32768.0


class FinalReader:
    """faster-whisper on CPU; one re-read at a time."""

    def __init__(self, models_dir: Path, threads: int = 4):
        self.models_dir = models_dir
        self.threads = threads
        self.model: Any = None
        self.model_name: str | None = None
        self.error: str | None = None
        self._lock = threading.Lock()

    def load(self, model: FinalModel) -> None:
        """Download if needed, then swap in; any model already loaded serves
        until then, and stays if this one fails."""
        from faster_whisper import WhisperModel

        path = ensure_model(model, self.models_dir / model.name)
        loaded = WhisperModel(
            str(path),
            device="cpu",
            compute_type="int8",
            cpu_threads=self.threads,
            local_files_only=True,
        )
        with self._lock:
            self.model, self.model_name = loaded, model.name

    def window_sec(self) -> float:
        """How long the loaded model takes over one window; the best of five, as
        other services are often starting at the same time."""
        window = np.zeros((80, 3000), np.float32)
        took = []
        for _ in range(5):
            with self._lock:
                started = time.monotonic()
                np.asarray(self.model.encode(window))
                took.append(time.monotonic() - started)
        return min(took)

    def transcribe_words(self, audio: np.ndarray, prompt: str | None) -> list[dict]:
        """One finished 16 kHz utterance, with per-word times."""
        with self._lock:
            segments, _ = self.model.transcribe(
                audio,
                language="en",
                beam_size=1,
                vad_filter=False,
                condition_on_previous_text=False,
                initial_prompt=prompt or None,
                word_timestamps=True,
                # TASK-4502: retries at higher temperatures took a 5 s clip from
                # 0.8 s to 24 s, long after the call had given up on it.
                temperature=0.0,
                max_new_tokens=MAX_TOKENS_EXTRA
                + int(MAX_TOKENS_PER_SEC * audio.size / MODEL_RATE),
            )
            return [
                {"text": w.word.strip(), "start": float(w.start), "end": float(w.end)}
                for s in segments
                if s.words
                and sum(w.probability for w in s.words) / len(s.words) >= MIN_CONFIDENCE
                for w in s.words
                if w.word.strip()
            ]
