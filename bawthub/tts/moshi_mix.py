"""Mixed Moshi voices, blended on the fly (TASK-3472).

moshi-server loads its voice files only at startup, but its streaming
websocket accepts a ``Voice`` message (a speaker embedding) before the first
``Text``. A mix is therefore just a curated Moshi row whose config carries
``mix: [{path, weight}]``: on each request the backend blends the source
voices' published embeddings (weighted, normalised) and sends the result.
No file lands on the TTS server and nothing restarts.

Source embeddings come from the pinned voices repo revision and are cached
in memory; sources must be published voices (hand-placed local files and
other mixes can't be fetched).
"""

from __future__ import annotations

import json
import logging
import struct
import threading
import urllib.request
from dataclasses import dataclass
from typing import Any, Callable

import numpy as np

from bawthub.tts.moshi_embeddings import MOSHI_EMBEDDING_SUFFIX
from bawthub.tts.moshi_voice_pins import voice_pins

logger = logging.getLogger(__name__)

MIX_PREFIX = "bawthub-mix/"
_FETCH_TIMEOUT_SEC = 20.0
_cache: dict[str, np.ndarray] = {}
_lock = threading.Lock()


class MixError(ValueError):
    """A mix that can't be built (unknown source, bad file, bad weights)."""


@dataclass(frozen=True)
class VoiceEmbedding:
    values: np.ndarray  # float32, shape [1, 512, 125]
    # A real voice path for the query string, so moshi-server accepts the
    # request; the Voice message overrides it.
    carrier_path: str

    def wire_message(self) -> dict[str, Any]:
        return {
            "type": "Voice",
            "embeddings": self.values.ravel().tolist(),
            "shape": list(self.values.shape),
        }


def is_mix_path(path: str | None) -> bool:
    return bool(path) and str(path).startswith(MIX_PREFIX)


def parse_safetensors(data: bytes) -> np.ndarray:
    """The single float32 tensor in a Moshi speaker embedding file."""
    if len(data) < 8:
        raise MixError("embedding file is truncated")
    (header_len,) = struct.unpack("<Q", data[:8])
    header = json.loads(data[8 : 8 + header_len])
    tensors = {k: v for k, v in header.items() if k != "__metadata__"}
    if len(tensors) != 1:
        raise MixError("embedding file must hold exactly one tensor")
    meta = next(iter(tensors.values()))
    if meta.get("dtype") != "F32":
        raise MixError(f"unsupported embedding dtype {meta.get('dtype')!r}")
    start, end = meta["data_offsets"]
    body = data[8 + header_len + start : 8 + header_len + end]
    return np.frombuffer(body, dtype="<f4").reshape(meta["shape"]).astype(np.float32)


def fetch_published(path: str) -> bytes:
    pins = voice_pins()
    if pins is None:
        raise MixError("the pinned voices manifest is missing")
    file = path + MOSHI_EMBEDDING_SUFFIX
    if file not in pins.files:
        raise MixError(f"{path!r} is not a published voice and can't be mixed")
    with urllib.request.urlopen(pins.url(file), timeout=_FETCH_TIMEOUT_SEC) as r:
        return r.read()


def source_embedding(
    path: str, fetch: Callable[[str], bytes] = fetch_published
) -> np.ndarray:
    if is_mix_path(path):
        raise MixError("a mix can't be a source of another mix")
    with _lock:
        cached = _cache.get(path)
    if cached is not None:
        return cached
    values = parse_safetensors(fetch(path))
    with _lock:
        _cache[path] = values
    return values


def blend(
    sources: list[tuple[str, float]], fetch: Callable[[str], bytes] = fetch_published
) -> VoiceEmbedding:
    if not 2 <= len(sources) <= 3:
        raise MixError("a mix needs 2 or 3 source voices")
    total = sum(w for _, w in sources)
    if total <= 0 or any(w < 0 for _, w in sources):
        raise MixError("mix weights must be positive")
    arrays = [source_embedding(p, fetch) for p, _ in sources]
    shape = arrays[0].shape
    if any(a.shape != shape for a in arrays):
        raise MixError("source embeddings have different shapes")
    mixed = sum(a * (w / total) for a, (_, w) in zip(arrays, sources, strict=False))
    carrier = max(sources, key=lambda s: s[1])[0]
    return VoiceEmbedding(np.asarray(mixed, dtype=np.float32), carrier)


def embedding_for_path(
    path: str, fetch: Callable[[str], bytes] = fetch_published
) -> VoiceEmbedding:
    """The blended embedding of the saved mix whose row has this path."""
    from bawthub.tts.settings import get_store

    for row in get_store().voices("moshi"):
        if row.config.get("path_on_server") == path and row.config.get("mix"):
            return blend(
                [(s["path"], float(s["weight"])) for s in row.config["mix"]], fetch
            )
    raise MixError(f"no saved mix for {path!r}")


def clear_cache() -> None:
    with _lock:
        _cache.clear()
