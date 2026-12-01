"""Moshi worker configs are rewritten to pinned, SHA-256-checked local model files."""

import hashlib
import importlib.util
import io
import tomllib
from collections.abc import Callable
from pathlib import Path
from types import ModuleType

import pytest

_ROOT = Path(__file__).resolve().parents[1]


def _load() -> ModuleType:
    spec = importlib.util.spec_from_file_location(
        "pinned_models", _ROOT / "services/moshi-server/pinned_models.py"
    )
    assert spec and spec.loader
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


pm = _load()

_STT = "kyutai/stt-1b-en_fr-candle"
_TTS = "kyutai/tts-1.6b-en_fr"


def _fake_pins(monkeypatch: pytest.MonkeyPatch, tamper: str | None = None) -> list[str]:
    """Replace pinned files with tiny stand-ins and serve them; return URLs."""
    data: dict[tuple[str, str], bytes] = {}
    pins = {}
    for repo, (rev, files) in pm.PINS.items():
        fake = {}
        for rel in files:
            body = f"{repo}/{rel}".encode()
            data[(repo, rel)] = b"x" + body if rel == tamper else body
            fake[rel] = (hashlib.sha256(body).hexdigest(), len(body))
        pins[repo] = (rev, fake)
    voice = "v/a.1e68beda@240.safetensors"
    data[(pm.VOICES_REPO, voice)] = voice.encode()
    pins[pm.VOICES_REPO] = (
        "2" * 40,
        {voice: (hashlib.sha256(voice.encode()).hexdigest(), len(voice))},
    )
    monkeypatch.setattr(pm, "PINS", pins)
    real_pin = pm._pin
    monkeypatch.setattr(
        pm, "_pin", lambda repo: pins[repo] if repo in pins else real_pin(repo)
    )
    requested: list[str] = []

    def urlopen(url: str, timeout: float | None = None):
        requested.append(url)
        for (repo, rel), body in data.items():
            if (
                url
                == f"https://huggingface.co/{repo}/resolve/{pins[repo][0]}/{pm.urllib.parse.quote(rel)}"
            ):
                return io.BytesIO(body)
        raise AssertionError(url)

    monkeypatch.setattr(pm.urllib.request, "urlopen", urlopen)
    return requested


def test_stt_config_rewritten_to_local_pinned_files(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
):
    requested = _fake_pins(monkeypatch)
    source = (_ROOT / "services/moshi-server/configs/stt.toml").read_text()
    out = tomllib.loads(pm.rewrite_config(source, tmp_path))
    asr = out["modules"]["asr"]
    assert asr["lm_model_file"] == str(tmp_path / _STT / "model.safetensors")
    assert Path(asr["audio_tokenizer_file"]).read_bytes().endswith(b"@125.safetensors")
    assert "hf://" not in pm.rewrite_config(source, tmp_path)
    assert len(requested) == 3  # second rewrite reuses the verified cache
    assert all(
        "/resolve/095e38f6242006a93c2541149b181988397f5c7c/" in u for u in requested
    )


def test_tts_py_module_gets_local_checkpoint(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
):
    _fake_pins(monkeypatch)
    source = (
        'authorized_ids = ["t"]\n\n[modules.tts_py]\ntype = "Py"\n'
        'text_tokenizer_file = "hf://kyutai/tts-1.6b-en_fr/tokenizer_spm_8k_en_fr_audio.model"\n\n'
        '[modules.tts_py.py]\nvoice_folder = "hf-snapshot://kyutai/tts-voices/**/*.safetensors"\n'
    )
    out = tomllib.loads(pm.rewrite_config(source, tmp_path))
    py = out["modules"]["tts_py"]["py"]
    local = tmp_path / _TTS
    assert py["moshi_weight"] == str(local / "dsm_tts_1e68beda@240.safetensors")
    assert py["config_path"] == str(local / "config.json")
    assert py["voice_folder"] == str(tmp_path / pm.VOICES_REPO)
    assert out["modules"]["tts_py"]["text_tokenizer_file"] == str(
        local / "tokenizer_spm_8k_en_fr_audio.model"
    )


def test_wrong_hash_fails_closed(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    _fake_pins(monkeypatch, tamper="model.safetensors")
    source = (_ROOT / "services/moshi-server/configs/stt.toml").read_text()
    with pytest.raises(pm.ModelFetchError, match="pinned (SHA-256|size)"):
        pm.rewrite_config(source, tmp_path)
    assert not (tmp_path / _STT).exists()
    assert list((tmp_path / "kyutai").iterdir()) == []


def test_unpinned_reference_fails_closed(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
):
    requested = _fake_pins(monkeypatch)
    source = '[modules.asr]\nlm_model_file = "hf://someone/other/model.safetensors"\n'
    with pytest.raises(pm.ModelFetchError, match="not a pinned"):
        pm.rewrite_config(source, tmp_path)
    assert requested == []


def test_prepare_swaps_config_argument(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    _fake_pins(monkeypatch)
    monkeypatch.setattr(pm.tempfile, "gettempdir", lambda: str(tmp_path))
    cfg = _ROOT / "services/moshi-server/configs/stt.toml"
    args = pm.prepare(tmp_path / "models", ["worker", "--config", str(cfg)])
    assert args[:2] == ["worker", "--config"]
    assert Path(args[2]) == tmp_path / "pinned-stt.toml"
    assert "hf://" not in Path(args[2]).read_text()


def test_prepare_missing_config_fails_clearly(tmp_path: Path):
    with pytest.raises(pm.ModelFetchError, match="did not appear"):
        pm.prepare(tmp_path, ["worker", "--config", str(tmp_path / "tts.toml")], 0)


def test_stale_staging_cleared_per_repo(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
):
    _fake_pins(monkeypatch)
    parent = tmp_path / "kyutai"
    (parent / ".moshi-stt-1b-en_fr-candle-killed").mkdir(parents=True)
    (parent / ".moshi-tts-1.6b-en_fr-inflight").mkdir()
    pm.ensure_repo(tmp_path, _STT)
    names = sorted(p.name for p in parent.iterdir())
    assert names == [".moshi-tts-1.6b-en_fr-inflight", "stt-1b-en_fr-candle"]


def test_pins_cover_both_repos():
    assert pm.PINS[_STT][0] == "095e38f6242006a93c2541149b181988397f5c7c"
    assert pm.PINS[_TTS][0] == "f65439609986c392cb12df63938abcc550c3fb15"
    assert set(pm.TTS_PY_FILES.values()) <= set(pm.PINS[_TTS][1])


def test_voice_folder_rewritten_to_pinned_embeddings(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
):
    import json

    files = {"expresso/a.1e68beda@240.safetensors": b"emb-a", "vctk/b.wav": b"wav"}
    rev = "1" * 40
    manifest = tmp_path / "manifest.json"
    manifest.write_text(
        json.dumps(
            {
                "repo": pm.VOICES_REPO,
                "revision": rev,
                "files": {
                    p: [hashlib.sha256(b).hexdigest(), len(b)] for p, b in files.items()
                },
            }
        )
    )
    monkeypatch.setattr(pm, "VOICES_MANIFEST", manifest)
    requested: list[str] = []

    def urlopen(url: str, timeout: float | None = None):
        requested.append(url)
        prefix = f"https://huggingface.co/{pm.VOICES_REPO}/resolve/{rev}/"
        rel = pm.urllib.parse.unquote(url.removeprefix(prefix))
        return io.BytesIO(files[rel])

    monkeypatch.setattr(pm.urllib.request, "urlopen", urlopen)
    models = tmp_path / "models"
    src = '[modules.tts]\ntype = "Py"\nvoice_folder = "hf-snapshot://kyutai/tts-voices/**/*.safetensors"\n'
    monkeypatch.setattr(pm, "ensure_repo", _wrap_tts_only(pm.ensure_repo, models))
    out = tomllib.loads(pm.rewrite_config(src, models))
    assert out["modules"]["tts"]["voice_folder"] == str(models / pm.VOICES_REPO)
    assert (
        models / pm.VOICES_REPO / "expresso/a.1e68beda@240.safetensors"
    ).read_bytes() == b"emb-a"
    assert len(requested) == 1  # only embeddings are fetched

    with pytest.raises(pm.ModelFetchError):
        pm.rewrite_config(
            '[modules.tts]\nvoice_folder = "hf-snapshot://other/repo/*"\n', models
        )


def _wrap_tts_only(real: Callable[[Path, str], Path], models: Path):
    """Skip the large TTS checkpoint fetch; the voices repo goes through for real."""

    def ensure(models_dir: Path, repo: str) -> Path:
        return real(models_dir, repo) if repo == pm.VOICES_REPO else models_dir / repo

    return ensure
