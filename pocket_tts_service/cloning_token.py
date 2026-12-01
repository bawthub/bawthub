"""Owner's Hugging Face token for the gated cloning checkpoint (TASK-2664).

The token lives only in a private file on Pocket's persistent volume (0600, written
atomically) and is read by huggingface_hub through HF_TOKEN_PATH. It is never
returned, logged or placed in the environment, and never baked into an image.
"""

import os
import tempfile
from pathlib import Path

from .runtime import CLONING_REPOSITORY, MODEL_REVISION

INVALID = "invalid_token"
TERMS = "terms_not_accepted"
NETWORK = "network"


def check(token: str) -> str | None:
    """None when the token can read the gated cloning checkpoint, else a reason."""
    token = (token or "").strip()
    if not token or len(token) > 256 or any(c.isspace() for c in token):
        return INVALID
    from huggingface_hub import HfApi
    from huggingface_hub.errors import GatedRepoError, HfHubHTTPError

    api = HfApi()
    try:
        api.whoami(token=token)
    except HfHubHTTPError as exc:
        status = getattr(exc.response, "status_code", None)
        return INVALID if status in (401, 403) else NETWORK
    except Exception:
        return NETWORK
    try:
        api.auth_check(CLONING_REPOSITORY, token=token)
        # auth_check passing means access; confirm the pinned revision is readable too.
        api.model_info(CLONING_REPOSITORY, revision=MODEL_REVISION, token=token)
    except GatedRepoError:
        return TERMS
    except HfHubHTTPError as exc:
        status = getattr(exc.response, "status_code", None)
        if status in (401, 403):
            return TERMS
        return NETWORK
    except Exception:
        return NETWORK
    return None


def present(path: Path) -> bool:
    try:
        return path.is_file() and not path.is_symlink() and path.stat().st_size > 0
    except OSError:
        return False


def store(path: Path, token: str) -> None:
    path.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
    fd, name = tempfile.mkstemp(prefix=".hf-token-", dir=path.parent)
    try:
        os.fchmod(fd, 0o600)
        with os.fdopen(fd, "w") as handle:
            handle.write(token.strip())
        os.replace(name, path)
    except BaseException:
        Path(name).unlink(missing_ok=True)
        raise


def remove(path: Path) -> None:
    path.unlink(missing_ok=True)


def checkpoint_size(token_file: Path) -> int | None:
    """Total bytes of the pinned gated weights, read with the stored token; None if unknown."""
    try:
        from huggingface_hub import HfApi

        info = HfApi().model_info(
            CLONING_REPOSITORY,
            revision=MODEL_REVISION,
            files_metadata=True,
            token=token_file.read_text().strip(),
        )
        return (
            sum(
                (s.size or 0)
                for s in info.siblings or []
                if s.rfilename.endswith(".safetensors")
            )
            or None
        )
    except Exception:
        return None


def download_progress(cache_dir: Path) -> int:
    """Bytes of the gated checkpoint on disk so far, including partial blobs."""
    root = (
        cache_dir / "hub" / f"models--{CLONING_REPOSITORY.replace('/', '--')}" / "blobs"
    )
    total = 0
    try:
        for entry in root.iterdir():
            try:
                total += entry.stat().st_size
            except OSError:
                pass
    except OSError:
        return 0
    return total
