"""Checksum-verified Vosk model fetch into a cache volume on first start.

Images carry no model weights. The pinned archive is downloaded from its
original source, checked against ``MODEL_SHA256``, extracted into a staging
directory beside the destination and published by rename with a marker that
records the verified checksum. Later starts trust only a matching marker; a
directory without one is reported, never overwritten.
"""

import hashlib
import shutil
import sys
import tempfile
import urllib.request
import zipfile
from pathlib import Path, PurePosixPath

from cpu_stt_service.runtime import MODEL_NAME, MODEL_SHA256

MODEL_URL = f"https://alphacephei.com/vosk/models/{MODEL_NAME}.zip"
MARKER = ".verified-sha256"
STAGING_PREFIX = ".vosk-"


class ModelFetchError(RuntimeError):
    pass


def _download(archive: Path) -> None:
    try:
        with (
            urllib.request.urlopen(MODEL_URL, timeout=60) as response,
            archive.open("wb") as output,
        ):
            total = 0
            while chunk := response.read(1024 * 1024):
                total += len(chunk)
                if total > 64 * 1024 * 1024:
                    raise ModelFetchError("Vosk model archive exceeds expected size")
                output.write(chunk)
    except OSError as exc:  # URLError, timeouts, resets, disk full
        raise ModelFetchError(
            f"Could not download the Vosk model from {MODEL_URL}: {exc}"
        ) from exc


def _clear_stale_staging(parent: Path) -> None:
    # A download killed mid-way (container stop, reboot) never reaches the
    # finally below. One worker owns each model volume, so leftovers are stale.
    for stale in parent.glob(STAGING_PREFIX + "*"):
        shutil.rmtree(stale, ignore_errors=True)


def install_model(destination: Path) -> Path:
    if destination.exists():
        raise ValueError("Model destination must not exist")
    destination.parent.mkdir(parents=True, exist_ok=True)
    _clear_stale_staging(destination.parent)
    tmp = Path(tempfile.mkdtemp(prefix=STAGING_PREFIX, dir=destination.parent))
    try:
        archive = tmp / "model.zip"
        _download(archive)
        with archive.open("rb") as source:
            checksum = hashlib.file_digest(source, "sha256").hexdigest()
        if checksum != MODEL_SHA256:
            raise ModelFetchError(
                f"Downloaded Vosk model {MODEL_NAME} does not match the pinned "
                f"SHA-256 (got {checksum}); nothing was installed"
            )
        with zipfile.ZipFile(archive) as zip_file:
            for entry in zip_file.infolist():
                path = PurePosixPath(entry.filename)
                if (
                    path.is_absolute()
                    or ".." in path.parts
                    or not path.parts
                    or path.parts[0] != MODEL_NAME
                    or (entry.external_attr >> 16) & 0o170000 == 0o120000
                ):
                    raise ModelFetchError("Unsafe model archive entry")
            zip_file.extractall(tmp)
        staged = tmp / MODEL_NAME
        (staged / MARKER).write_text(MODEL_SHA256)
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
    if not marker.is_file() or marker.read_text().strip() != MODEL_SHA256:
        raise ModelFetchError(
            f"{destination} is not a verified {MODEL_NAME} download; "
            "remove it to download the pinned model again"
        )
    return destination


def ensure_model(destination: Path) -> Path:
    """Return a verified model directory, downloading it on first use."""
    if destination.exists():
        return verify(destination)
    return install_model(destination)


if __name__ == "__main__":
    ensure_model(Path(sys.argv[1]))
