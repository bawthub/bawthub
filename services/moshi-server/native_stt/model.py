"""Fetch the Kyutai CC BY 4.0 checkpoint used by the upstream MLX VAD example."""

import argparse
import hashlib
import os
import tempfile
from pathlib import Path
from urllib.parse import quote
from urllib.request import urlopen

REPO = "kyutai/stt-1b-en_fr-candle"
REVISION = "095e38f6242006a93c2541149b181988397f5c7c"
FILES = {
    "config.json": (
        1315,
        "a3f1c6f7a39fca1fb1bbff68eaabc560b8037d2cdc68aa1f489859949a4223de",
    ),
    "model.safetensors": (
        1978522200,
        "b9e97c53229dce728d65c76bfa892f7b563c69d671899f0ebc6518582dddec6f",
    ),
    "tokenizer_en_fr_audio_8000.model": (
        120378,
        "cd87dd5d17169151782ac700280ec057e5d658a9afbe238a048ea5ff318cce69",
    ),
    "mimi-pytorch-e351c8d8@125.safetensors": (
        384644900,
        "09b782f0629851a271227fb9d36db65c041790365f11bbe5d3d59369cf863f50",
    ),
}
CHUNK_SIZE = 4 * 1024 * 1024


def _matches(path: Path, size: int, expected: str) -> bool:
    if path.is_symlink() or not path.is_file() or path.stat().st_size != size:
        return False
    digest = hashlib.sha256()
    with path.open("rb") as source:
        while chunk := source.read(CHUNK_SIZE):
            digest.update(chunk)
    return digest.hexdigest() == expected


def _download(path: Path, size: int, expected: str) -> None:
    url = f"https://huggingface.co/{REPO}/resolve/{REVISION}/{quote(path.name)}"
    staged: Path | None = None
    try:
        with tempfile.NamedTemporaryFile(dir=path.parent, delete=False) as out:
            staged = Path(out.name)
            digest = hashlib.sha256()
            total = 0
            with urlopen(url, timeout=60) as response:
                while chunk := response.read(CHUNK_SIZE):
                    total += len(chunk)
                    if total > size:
                        raise ValueError(f"{path.name} exceeds its pinned size")
                    digest.update(chunk)
                    out.write(chunk)
        if total != size or digest.hexdigest() != expected:
            raise ValueError(f"{path.name} does not match its pinned size and SHA-256")
        os.replace(staged, path)
    finally:
        if staged is not None:
            staged.unlink(missing_ok=True)


def prepare(cache: Path, *, fetch: bool = False) -> Path:
    """Verify every asset before use; only the installer may fetch a missing asset."""
    root = cache / REVISION
    if fetch:
        cache.mkdir(parents=True, exist_ok=True, mode=0o700)
        root.mkdir(exist_ok=True, mode=0o700)
    for name, (size, digest) in FILES.items():
        path = root / name
        if _matches(path, size, digest):
            continue
        if not fetch:
            raise ValueError(f"Unverified STT model asset: {name}")
        _download(path, size, digest)
    return root


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("cache", type=Path)
    parser.add_argument("--fetch", action="store_true")
    args = parser.parse_args()
    print(prepare(args.cache, fetch=args.fetch))
