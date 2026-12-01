"""Pinned, SHA-256-checked Whisper model fetch into a cache volume on first start.

Images carry no model weights. Each file is downloaded at ``MODEL_REVISION``
from Hugging Face, checked for size and SHA-256 in a staging directory beside
the destination, and published by rename with a marker. Later starts trust
only a matching marker; a directory without one is reported, never
overwritten.
"""

import hashlib
import shutil
import sys
import tempfile
import urllib.request
from pathlib import Path

from whisper_stt_service.runtime import MODEL_REPO, MODEL_REVISION

# (sha256, size) at MODEL_REVISION.
FILES: dict[str, tuple[str, int]] = {
    "config.json": (
        "b0253ea6c0d3bea6b1e19e91a02acfd3b53f4467362efcb5a3e6b16c9b3a9b7e",
        2263,
    ),
    "model.bin": (
        "e76620f83d5f5b69efd3d87e3dc180c1bd21df9fbebacfd4335e5e1efcc018da",
        1617884929,
    ),
    "preprocessor_config.json": (
        "7ccc62c6f2765af1f3b46c00c9b5894426835a05021c8b9c01eecb6dfb542711",
        340,
    ),
    "tokenizer.json": (
        "297b13372ac43916285644fb9687add3cc62ee2a1adb60da3dc25cc94c1871fd",
        2710337,
    ),
    "vocabulary.json": (
        "c69260f2ab26d659b7c398f9a2b2b48ed0df16c3b47d7326782fd9cba71690c1",
        1068114,
    ),
}
MARKER = ".verified-revision"
STAGING_PREFIX = ".whisper-"


class ModelFetchError(RuntimeError):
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
                    raise ModelFetchError(
                        f"Whisper model file {rel} exceeds its pinned size"
                    )
                digest.update(chunk)
                out.write(chunk)
    except OSError as exc:  # URLError, timeouts, resets, disk full
        raise ModelFetchError(
            f"Could not download Whisper model file {rel} from huggingface.co: {exc}"
        ) from exc
    if total != expected_size or digest.hexdigest() != expected_sha:
        raise ModelFetchError(
            f"Downloaded Whisper model file {rel} does not match the pinned "
            "SHA-256; nothing was installed"
        )


def install_model(destination: Path) -> Path:
    if destination.exists():
        raise ValueError("Model destination must not exist")
    destination.parent.mkdir(parents=True, exist_ok=True)
    # A download killed mid-way (container stop, reboot) never reaches the
    # finally below. One worker owns each model volume, so leftovers are stale.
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
            # Another starter published first; use it only if it verifies.
            return verify(destination)
        return destination
    finally:
        shutil.rmtree(tmp, ignore_errors=True)


def verify(destination: Path) -> Path:
    marker = destination / MARKER
    if not marker.is_file() or marker.read_text().strip() != MODEL_REVISION:
        raise ModelFetchError(
            f"{destination} is not a verified Whisper download; "
            "remove it to download the pinned model again"
        )
    wrong = [
        rel
        for rel, (_sha, size) in FILES.items()
        if not (destination / rel).is_file()
        or (destination / rel).stat().st_size != size
    ]
    if wrong:
        raise ModelFetchError(f"Whisper model cache is incomplete or altered: {wrong}")
    return destination


def ensure_model(destination: Path) -> Path:
    """Return a verified model directory, downloading it on first use."""
    if destination.exists():
        return verify(destination)
    return install_model(destination)


if __name__ == "__main__":
    ensure_model(Path(sys.argv[1]))
