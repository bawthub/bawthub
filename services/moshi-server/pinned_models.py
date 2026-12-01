"""Pinned, SHA-256-checked Moshi model files (opt-in with MOSHI_MODELS_DIR).

moshi-server resolves ``hf://repo/file`` at the repository's latest commit
and loads the Python TTS checkpoint the same way. With MOSHI_MODELS_DIR set,
the entrypoint runs ``prepare`` first: every ``hf://`` file the worker config
names is fetched at a pinned revision into the models volume, checked for
size and SHA-256, and the worker starts from a rewritten config that uses
those local paths. Voice folders (``hf-snapshot://kyutai/tts-voices/...``)
are fetched the same way from tts_voices_manifest.json (embeddings only) and
rewritten to the local folder. A reference that is not pinned fails closed.

Usage: pinned_models.py prepare MODELS_DIR <moshi-server args...>
Prints the worker arguments to exec, with --config pointing at the rewrite.
"""

import hashlib
import json
import shutil
import sys
import tempfile
import time
import tomllib
import urllib.parse
import urllib.request
from pathlib import Path

# repo -> (revision, {file: (sha256, size)})
PINS: dict[str, tuple[str, dict[str, tuple[str, int]]]] = {
    "kyutai/stt-1b-en_fr-candle": (
        "095e38f6242006a93c2541149b181988397f5c7c",
        {
            "model.safetensors": (
                "b9e97c53229dce728d65c76bfa892f7b563c69d671899f0ebc6518582dddec6f",
                1978522200,
            ),
            "tokenizer_en_fr_audio_8000.model": (
                "cd87dd5d17169151782ac700280ec057e5d658a9afbe238a048ea5ff318cce69",
                120378,
            ),
            "mimi-pytorch-e351c8d8@125.safetensors": (
                "09b782f0629851a271227fb9d36db65c041790365f11bbe5d3d59369cf863f50",
                384644900,
            ),
        },
    ),
    "kyutai/tts-1.6b-en_fr": (
        "f65439609986c392cb12df63938abcc550c3fb15",
        {
            "config.json": (
                "fa750c09900257f65350444bc6ff4ddbdfe8a7023f4c6428b99567e1618ffdb1",
                2423,
            ),
            "dsm_tts_1e68beda@240.safetensors": (
                "726ddadd90a080c89cbc6b217745296ef32d8e25666d30f81a09e8ae5c9e0f0c",
                3683719712,
            ),
            "tokenizer-e351c8d8-checkpoint125.safetensors": (
                "09b782f0629851a271227fb9d36db65c041790365f11bbe5d3d59369cf863f50",
                384644900,
            ),
            "tokenizer_spm_8k_en_fr_audio.model": (
                "cd87dd5d17169151782ac700280ec057e5d658a9afbe238a048ea5ff318cce69",
                120378,
            ),
        },
    ),
}
# The Python TTS module's checkpoint (tts.py Config keys) at its default repo.
TTS_REPO = "kyutai/tts-1.6b-en_fr"
TTS_PY_FILES = {
    "moshi_weight": "dsm_tts_1e68beda@240.safetensors",
    "mimi_weight": "tokenizer-e351c8d8-checkpoint125.safetensors",
    "config_path": "config.json",
    "tokenizer": "tokenizer_spm_8k_en_fr_audio.model",
}
VOICES_REPO = "kyutai/tts-voices"
VOICES_MANIFEST = Path(__file__).with_name("tts_voices_manifest.json")
MARKER = ".verified-revision"
STAGING_PREFIX = ".moshi-"


class ModelFetchError(RuntimeError):
    pass


def _pin(repo: str) -> tuple[str, dict[str, tuple[str, int]]]:
    """(revision, {file: (sha256, size)}) for a pinned repo."""
    if repo == VOICES_REPO:
        manifest = json.loads(VOICES_MANIFEST.read_text())
        files = {
            path: (sha, size)
            for path, (sha, size) in manifest["files"].items()
            if path.endswith(".safetensors")
        }
        return manifest["revision"], files
    return PINS[repo]


def _fetch_file(repo: str, revision: str, rel: str, target: Path) -> None:
    sha, size = _pin(repo)[1][rel]
    url = f"https://huggingface.co/{repo}/resolve/{revision}/{urllib.parse.quote(rel)}"
    digest, total = hashlib.sha256(), 0
    try:
        with (
            urllib.request.urlopen(url, timeout=60) as response,
            target.open("wb") as out,
        ):
            while chunk := response.read(4 * 1024 * 1024):
                total += len(chunk)
                if total > size:
                    raise ModelFetchError(
                        f"Moshi model file {repo}/{rel} exceeds its pinned size"
                    )
                digest.update(chunk)
                out.write(chunk)
    except OSError as exc:
        raise ModelFetchError(
            f"Could not download Moshi model file {repo}/{rel}: {exc}"
        ) from exc
    if total != size or digest.hexdigest() != sha:
        raise ModelFetchError(
            f"Downloaded Moshi model file {repo}/{rel} does not match the pinned SHA-256"
        )


def verify(repo: str, destination: Path) -> Path:
    revision, files = _pin(repo)
    marker = destination / MARKER
    if not marker.is_file() or marker.read_text().strip() != revision:
        raise ModelFetchError(
            f"{destination} is not a verified {repo} download; remove it to fetch again"
        )
    wrong = [
        rel
        for rel, (_sha, size) in files.items()
        if not (destination / rel).is_file()
        or (destination / rel).stat().st_size != size
    ]
    if wrong:
        raise ModelFetchError(
            f"Moshi model cache {destination} is incomplete or altered: {wrong}"
        )
    return destination


def ensure_repo(models_dir: Path, repo: str) -> Path:
    """Return the verified local copy of a pinned repo, fetching it on first use."""
    destination = models_dir / repo
    if destination.exists():
        return verify(repo, destination)
    revision, files = _pin(repo)
    destination.parent.mkdir(parents=True, exist_ok=True)
    # A fetch killed mid-way never reaches the finally below. Each repo has one
    # fetching worker (STT or TTS), so its own leftover staging dirs are stale.
    prefix = f"{STAGING_PREFIX}{destination.name}-"
    for stale in destination.parent.glob(prefix + "*"):
        shutil.rmtree(stale, ignore_errors=True)
    tmp = Path(tempfile.mkdtemp(prefix=prefix, dir=destination.parent))
    try:
        staged = tmp / "repo"
        staged.mkdir()
        for rel in files:
            (staged / rel).parent.mkdir(parents=True, exist_ok=True)
            _fetch_file(repo, revision, rel, staged / rel)
        (staged / MARKER).write_text(revision)
        try:
            staged.rename(destination)
        except OSError:
            return verify(repo, destination)
        return destination
    finally:
        shutil.rmtree(tmp, ignore_errors=True)


def _local(models_dir: Path, ref: str) -> str:
    repo_file = ref.removeprefix("hf://")
    parts = repo_file.split("/")
    repo, rel = "/".join(parts[:2]), "/".join(parts[2:])
    if repo not in PINS or rel not in PINS[repo][1]:
        raise ModelFetchError(f"{ref} is not a pinned Moshi model file")
    return str(ensure_repo(models_dir, repo) / rel)


def _local_voices(models_dir: Path, ref: str) -> str:
    """hf-snapshot://kyutai/tts-voices/<pattern> -> the pinned local folder.

    moshi-server globs ``**/*<suffix>`` under the folder itself, so only the
    pattern's leading literal directories are kept."""
    parts = ref.removeprefix("hf-snapshot://").split("/")
    if "/".join(parts[:2]) != VOICES_REPO:
        raise ModelFetchError(f"{ref} is not a pinned Moshi voice folder")
    literal = []
    for part in parts[2:]:
        if any(ch in part for ch in "*?["):
            break
        literal.append(part)
    return str(ensure_repo(models_dir, VOICES_REPO).joinpath(*literal))


def _snapshot_refs(value: object):
    if isinstance(value, str) and value.startswith("hf-snapshot://"):
        yield value
    elif isinstance(value, dict):
        for item in value.values():
            yield from _snapshot_refs(item)


def _toml_str(value: str) -> str:
    return '"' + value.replace("\\", "\\\\").replace('"', '\\"') + '"'


def rewrite_config(text: str, models_dir: Path) -> str:
    """Point every hf:// model file at its pinned local copy."""
    config = tomllib.loads(text)
    out = text
    for module in config.get("modules", {}).values():
        for value in module.values():
            if isinstance(value, str) and value.startswith("hf://"):
                out = out.replace(
                    _toml_str(value), _toml_str(_local(models_dir, value))
                )
    for name, module in config.get("modules", {}).items():
        if module.get("type") != "Py":
            continue
        py = module.get("py", {})
        if py.get("hf_repo", TTS_REPO) != TTS_REPO:
            raise ModelFetchError(
                f"modules.{name}.py.hf_repo is not the pinned {TTS_REPO}"
            )
        local = ensure_repo(models_dir, TTS_REPO)
        keys = "".join(
            f"{key} = {_toml_str(str(local / rel))}\n"
            for key, rel in TTS_PY_FILES.items()
            if key not in py
        )
        header = f"[modules.{name}.py]\n"
        out = (
            out.replace(header, header + keys)
            if header in out
            else out + "\n" + header + keys
        )
    for ref in set(_snapshot_refs(config.get("modules", {}))):
        out = out.replace(_toml_str(ref), _toml_str(_local_voices(models_dir, ref)))
    if "hf-snapshot://" in out:
        raise ModelFetchError("Worker config still names an unpinned voice folder")
    if "hf://" in out:
        raise ModelFetchError("Worker config still names an unpinned hf:// model file")
    return out


def _wait_for(source: Path, timeout: float) -> None:
    """Wait for a config another service renders (the voice backend's tts.toml)."""
    deadline = time.monotonic() + timeout
    while not source.is_file():
        if time.monotonic() >= deadline:
            raise ModelFetchError(
                f"Worker config {source} did not appear within {timeout:.0f} s"
            )
        time.sleep(1)


def prepare(models_dir: Path, args: list[str], config_wait: float = 300) -> list[str]:
    try:
        index = args.index("--config") + 1
    except ValueError:
        return args
    source = Path(args[index])
    _wait_for(source, config_wait)
    target = Path(tempfile.gettempdir()) / f"pinned-{source.name}"
    target.write_text(rewrite_config(source.read_text(), models_dir))
    return [*args[:index], str(target), *args[index + 1 :]]


if __name__ == "__main__":
    if len(sys.argv) < 3 or sys.argv[1] != "prepare":
        sys.exit(__doc__)
    try:
        print("\0".join(prepare(Path(sys.argv[2]), sys.argv[3:])), end="")
    except ModelFetchError as exc:
        sys.exit(f"pinned_models: {exc}")
