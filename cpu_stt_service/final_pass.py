"""TASK-3527: Whisper small.en re-read of finished speech on CPU.

Vosk shows words while the caller talks but garbles many of them. When an
utterance ends, the backend's final pass (``bawthub/stt_final_pass.py``)
posts the whole clip to ``/api/transcribe``; this answers it on the CPU with
faster-whisper ``small.en`` (int8), the same contract as the GPU Whisper
service. On a laptop CPU it re-reads a sentence in about 1.6 s with roughly a
third of Vosk's word errors.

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
import urllib.request
from pathlib import Path
from typing import Any

import numpy as np

MODEL_REPO = "Systran/faster-whisper-small.en"
MODEL_REVISION = "d1d751a5f8271d482d14ca55d9e2deeebbae577f"
MODEL_NAME = "faster-whisper-small.en"
# (sha256, size) at MODEL_REVISION.
FILES: dict[str, tuple[str, int]] = {
    "config.json": (
        "666a9605530ac1f61fa8177f3702b4dacec9966749e42610839fcc32661d5fae",
        2657,
    ),
    "model.bin": (
        "62b2a45b05ee59acb4a5341b33ee35e041395d378d418a18acfe4c9e768ee37a",
        483545366,
    ),
    "tokenizer.json": (
        "929c5252409436dce1b38a75d1abbcb5e132d170d8e324e4e04ed915fa2d22df",
        2128466,
    ),
    "vocabulary.txt": (
        "ff77588746d3a2595d32ab5b69ffd7b95ce2441ac57533cb66fc3eb575a115cf",
        422309,
    ),
}
MARKER = ".verified-revision"
STAGING_PREFIX = ".whisper-"

INPUT_RATE = 24000
MODEL_RATE = 16000
# One Whisper window of 24 kHz audio.
MAX_FINAL_SAMPLES = 30 * INPUT_RATE
MAX_PROMPT_CHARS = 800


class FinalModelError(RuntimeError):
    pass


def _fetch_file(rel: str, target: Path) -> None:
    expected_sha, expected_size = FILES[rel]
    url = f"https://huggingface.co/{MODEL_REPO}/resolve/{MODEL_REVISION}/{rel}"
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


def verify(destination: Path) -> Path:
    marker = destination / MARKER
    if not marker.is_file() or marker.read_text().strip() != MODEL_REVISION:
        raise FinalModelError(
            f"{destination} is not a verified {MODEL_NAME} download; "
            "remove it to download the pinned model again"
        )
    wrong = [
        rel
        for rel, (_sha, size) in FILES.items()
        if not (destination / rel).is_file()
        or (destination / rel).stat().st_size != size
    ]
    if wrong:
        raise FinalModelError(f"Whisper model cache is incomplete or altered: {wrong}")
    return destination


def ensure_model(destination: Path) -> Path:
    """Return a verified model directory, downloading it on first use."""
    if destination.exists():
        return verify(destination)
    destination.parent.mkdir(parents=True, exist_ok=True)
    # A download killed mid-way never reaches the finally below; one worker
    # owns each model volume, so leftovers are stale.
    for stale in destination.parent.glob(STAGING_PREFIX + "*"):
        shutil.rmtree(stale, ignore_errors=True)
    tmp = Path(tempfile.mkdtemp(prefix=STAGING_PREFIX, dir=destination.parent))
    try:
        staged = tmp / "model"
        staged.mkdir()
        for rel in FILES:
            _fetch_file(rel, staged / rel)
        (staged / MARKER).write_text(MODEL_REVISION)
        try:
            staged.rename(destination)
        except OSError:
            return verify(destination)
        return destination
    finally:
        shutil.rmtree(tmp, ignore_errors=True)


def resample_to_model_rate(audio: np.ndarray) -> np.ndarray:
    """A whole 24 kHz clip to Whisper's 16 kHz."""
    pcm = (np.clip(audio, -1.0, 1.0) * 32767).astype("<i2").tobytes()
    pcm, _ = audioop.ratecv(pcm, 2, 1, INPUT_RATE, MODEL_RATE, None)
    return np.frombuffer(pcm, dtype="<i2").astype(np.float32) / 32768.0


class FinalReader:
    """faster-whisper small.en on CPU; one re-read at a time."""

    def __init__(self, model_path: Path, threads: int = 4):
        self.model_path = model_path
        self.threads = threads
        self.model: Any = None
        self.error: str | None = None
        self._lock = threading.Lock()

    def start(self) -> None:
        from faster_whisper import WhisperModel

        self.model = WhisperModel(
            str(self.model_path),
            device="cpu",
            compute_type="int8",
            cpu_threads=self.threads,
            local_files_only=True,
        )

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
            )
            return [
                {"text": w.word.strip(), "start": float(w.start), "end": float(w.end)}
                for s in segments
                for w in (s.words or [])
                if w.word.strip()
            ]
