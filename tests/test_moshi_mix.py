"""TASK-3472: Moshi voice mixes blended per request."""

import json
import struct

import numpy as np
import pytest

from bawthub.tts import moshi_mix
from bawthub.tts.settings.models import MoshiVoiceConfig


def _file(value: float) -> bytes:
    arr = np.full((1, 512, 125), value, dtype="<f4")
    header = json.dumps(
        {
            "speaker_wavs": {
                "dtype": "F32",
                "shape": [1, 512, 125],
                "data_offsets": [0, arr.nbytes],
            }
        }
    ).encode()
    return struct.pack("<Q", len(header)) + header + arr.tobytes()


@pytest.fixture(autouse=True)
def clear_cache_fixture():  # pyright: ignore[reportUnusedFunction]
    moshi_mix.clear_cache()
    yield
    moshi_mix.clear_cache()


def test_blend_is_weighted_and_normalised():
    files = {"a/x.wav": _file(1.0), "b/y.wav": _file(3.0)}
    emb = moshi_mix.blend([("a/x.wav", 0.6), ("b/y.wav", 0.2)], fetch=files.__getitem__)
    assert emb.values.shape == (1, 512, 125)
    assert np.allclose(emb.values, 0.75 * 1.0 + 0.25 * 3.0)
    assert emb.carrier_path == "a/x.wav"
    msg = emb.wire_message()
    assert msg["type"] == "Voice" and msg["shape"] == [1, 512, 125]
    assert len(msg["embeddings"]) == 512 * 125


def test_sources_are_cached():
    calls = []

    def fetch(path: str) -> bytes:
        calls.append(path)
        return _file(1.0)

    moshi_mix.blend([("a/x.wav", 0.5), ("a/x.wav", 0.5)], fetch=fetch)
    assert calls == ["a/x.wav"]


def test_rejects_mix_sources_and_bad_counts():
    with pytest.raises(moshi_mix.MixError):
        moshi_mix.blend(
            [("bawthub-mix/m.wav", 0.5), ("a/x.wav", 0.5)], fetch=lambda p: _file(1.0)
        )
    with pytest.raises(moshi_mix.MixError):
        moshi_mix.blend([("a/x.wav", 1.0)], fetch=lambda p: _file(1.0))


def test_unpublished_source_is_refused() -> None:
    with pytest.raises(moshi_mix.MixError):
        moshi_mix.fetch_published("not/a-real-voice.wav")


def test_config_accepts_mix():
    cfg = MoshiVoiceConfig.model_validate(
        {
            "path_on_server": "bawthub-mix/warm.wav",
            "local": True,
            "mix": [
                {"path": "a/x.wav", "weight": 0.5},
                {"path": "b/y.wav", "weight": 0.5},
            ],
        }
    )
    assert cfg.mix and len(cfg.mix) == 2
    with pytest.raises(ValueError):
        MoshiVoiceConfig.model_validate(
            {"path_on_server": "bawthub-mix/w.wav", "mix": [{"path": "a", "weight": 1}]}
        )
