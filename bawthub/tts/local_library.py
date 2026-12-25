"""Local voice library (TASK-2133): reference WAVs under a configured folder.

Add Voice browses it by folder next to the kyutai/tts-voices samples, and a
chosen file goes through the existing Pocket audition and registration, the
same as any other reference recording. The root is the ``pocket.library_root``
setting; every request path is relative to it and must resolve inside it.
The routes are plain functions so their disk reads run off the call loop.
"""

from __future__ import annotations

from pathlib import Path

from fastapi import APIRouter, HTTPException, Query, Response

from bawthub.tts.pocket_admin import MAX_REFERENCE_BYTES
from bawthub.tts.settings.models import PocketSettings, library_root_allowed
from bawthub.tts.settings.store import get_store

router = APIRouter()
MAX_PATH_CHARS = 1024


def library_root() -> Path | None:
    """The configured root, or None when it resolves outside the allowed roots.

    Checked again here, not only when saved: a link at that path can change
    to lead elsewhere (TASK-2373).
    """
    root = get_store().get(PocketSettings).library_root
    return Path(root) if library_root_allowed(root) else None


def resolve_inside(root: Path, rel: str) -> Path:
    """``rel`` below ``root``, symlinks resolved; anything outside is a 400.

    Absolute paths, ``..`` segments and links that leave the root are all
    rejected the same way, so the response never reveals what lies outside.
    """
    if len(rel) > MAX_PATH_CHARS or "\x00" in rel or "\\" in rel:
        raise HTTPException(400, "Invalid library path")
    parts = [p for p in rel.split("/") if p not in ("", ".")]
    if rel.startswith("/") or ".." in parts:
        raise HTTPException(400, "Invalid library path")
    real_root = root.resolve()
    target = real_root.joinpath(*parts).resolve()
    if target != real_root and real_root not in target.parents:
        raise HTTPException(400, "Invalid library path")
    return target


def _visible(entry: Path) -> bool:
    return not entry.name.startswith(".")


@router.get("/v1/tts/library/local")
def list_folder(path: str = Query("", max_length=MAX_PATH_CHARS)) -> dict:
    """One folder: its subfolders and WAV files, names sorted case-insensitively."""
    root = library_root()
    if root is None or not root.is_dir():
        return {"available": False, "path": "", "folders": [], "files": []}
    real_root = root.resolve()
    folder = resolve_inside(root, path)
    if not folder.is_dir():
        raise HTTPException(404, "No such library folder")
    here = "/".join(p for p in path.split("/") if p not in ("", "."))
    folders, files = [], []
    for entry in folder.iterdir():
        if not _visible(entry):
            continue
        try:
            real = entry.resolve()
        except OSError:
            continue
        if real != real_root and real_root not in real.parents:
            continue  # a link out of the library is not part of it
        # Paths stay in the caller's (link-preserving) namespace, not resolved.
        rel = f"{here}/{entry.name}" if here else entry.name
        if real.is_dir():
            folders.append({"name": entry.name, "path": rel})
        elif real.is_file() and entry.suffix.lower() == ".wav":
            files.append({"name": entry.name, "path": rel, "size": real.stat().st_size})
    key = lambda item: item["name"].casefold()  # noqa: E731
    return {
        "available": True,
        "path": here,
        "folders": sorted(folders, key=key),
        "files": sorted(files, key=key),
    }


@router.get("/v1/tts/library/local/file")
def get_file(
    path: str = Query(..., min_length=1, max_length=MAX_PATH_CHARS),
) -> Response:
    """A library WAV as a Pocket reference (same 10 MiB bound as uploads)."""
    root = library_root()
    if root is None or not root.is_dir():
        raise HTTPException(404, "No local voice library is configured")
    target = resolve_inside(root, path)
    if not target.is_file() or target.suffix.lower() != ".wav":
        raise HTTPException(404, "No such library recording")
    size = target.stat().st_size
    if not size or size > MAX_REFERENCE_BYTES:
        raise HTTPException(413, "Library recording is empty or over 10 MiB")
    return Response(target.read_bytes(), media_type="audio/wav")
