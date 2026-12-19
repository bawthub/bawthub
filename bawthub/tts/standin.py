"""Pocket stand-ins for a sleeping Moshi TTS (TASK-1678 slice 3).

While Moshi TTS is asleep or waking, a reply in a Moshi voice is spoken by a
Pocket (CPU) clone of that same voice's reference recording instead of
waiting out the wake, and the wake starts in the background so the next
reply is Moshi again. The decision is made once per reply, so a reply never
switches voice partway through.

A stand-in is an ordinary Pocket catalog voice with a deterministic ID
derived from the Moshi ``path_on_server``. Moshi voices in kyutai/tts-voices
keep the reference WAV at that path next to its embedding, so registration
fetches exactly the recording Moshi speaks from. A voice without a
registered stand-in keeps today's behavior: wait for Moshi to wake.
"""

from __future__ import annotations

import hashlib
import logging
import re
from typing import TYPE_CHECKING

import httpx

if TYPE_CHECKING:
    from bawthub.tts.base_provider import BaseTTSProvider

logger = logging.getLogger(__name__)

MAX_REFERENCE_BYTES = 10 * 1024 * 1024
_FETCH_TIMEOUT = httpx.Timeout(30.0, connect=5.0)


def standin_voice_id(engine_path: str) -> str:
    """Worker voice ID for a Moshi path: readable, unique, within the
    Pocket ID pattern ``[a-z][a-z0-9_-]{0,63}``.

    A saved mix (``bawthub-mix/<id>.wav``) has no published reference, so its
    stand-in is the Pocket voice registered under the mix's own ID, e.g.
    ``bawthub-mix/bawthub-male.wav`` -> ``bawthub-male``."""
    from bawthub.tts.moshi_mix import MIX_PREFIX

    if engine_path.startswith(MIX_PREFIX):
        own = engine_path[len(MIX_PREFIX) :].removesuffix(".wav")
        if re.fullmatch(r"[a-z][a-z0-9_-]{0,63}", own):
            return own
    stem = (
        engine_path.rsplit(".", 1)[0] if engine_path.endswith(".wav") else engine_path
    )
    slug = re.sub(r"[^a-z0-9]+", "-", stem.lower()).strip("-")[:44].strip("-")
    digest = hashlib.sha256(engine_path.encode()).hexdigest()[:10]
    return f"moshi-{slug}-{digest}" if slug else f"moshi-{digest}"


def standin_catalog_id(engine_path: str) -> str:
    return f"pocket:{standin_voice_id(engine_path)}"


def registered_standin(engine_path: str) -> str | None:
    """The enabled stand-in catalog ID for a Moshi path, if registered."""
    from bawthub.tts.settings.store import get_store

    catalog_id = standin_catalog_id(engine_path)
    row = get_store().voice("pocket", catalog_id)
    return catalog_id if row is not None and row.enabled else None


async def reply_voice(
    template: BaseTTSProvider, engine_voice: str
) -> tuple[BaseTTSProvider, str]:
    """Pick the engine for one whole reply.

    Unchanged unless the reply would go to Moshi while it isn't awake. Then
    the wake starts in the background, and a registered, healthy Pocket
    stand-in speaks this reply. Without one, the caller waits for the wake
    as before. Never raises: any doubt keeps the original choice.
    """
    if getattr(template, "provider_name", None) != "moshi":
        return template, engine_voice
    try:
        from bawthub.tts.idle_sleep import get_tts_power
        from bawthub.tts.registry import get_registry

        power = get_tts_power()
        if power.state == "awake":
            return template, engine_voice
        power.request_wake()
        standin = registered_standin(engine_voice)
        if standin is None:
            return template, engine_voice
        pocket = await get_registry().select_template(standin, strict=True)
        if pocket is None:
            logger.info("Pocket stand-in %s unavailable; waiting for Moshi", standin)
            return template, engine_voice
        logger.info(
            "Moshi TTS is %s; Pocket stand-in %s speaks this reply",
            power.state,
            standin,
        )
        return pocket, standin
    except Exception as exc:  # pragma: no cover - defensive
        logger.warning("Stand-in selection failed (%r); using Moshi", exc)
        return template, engine_voice


# ── Registration (operator action) ───────────────────────────────────────
def reference_url(voice_folder: str, engine_path: str) -> str | None:
    """Where Moshi's own reference WAV for ``engine_path`` is published: the
    pinned revision for the pinned voices repo, else the repo's latest."""
    from bawthub.tts import moshi_voice_pins
    from bawthub.tts.moshi_embeddings import HF_RESOLVE, snapshot_repo

    repo = snapshot_repo(voice_folder)
    if repo is None or not engine_path.endswith(".wav") or ".." in engine_path:
        return None
    path = engine_path.lstrip("/")
    pins = moshi_voice_pins.voice_pins()
    if pins is not None and pins.repo == repo:
        return pins.url(path) if path in pins.files else None
    return HF_RESOLVE.format(repo=repo, path=path)


def verify_reference(voice_folder: str, engine_path: str, wav: bytes) -> None:
    """A pinned reference must match the manifest's SHA-256 and size."""
    from bawthub.tts import moshi_voice_pins
    from bawthub.tts.moshi_embeddings import snapshot_repo

    pins = moshi_voice_pins.voice_pins()
    if pins is None or pins.repo != snapshot_repo(voice_folder):
        return
    sha, size = pins.files[engine_path.lstrip("/")]
    if len(wav) != size or hashlib.sha256(wav).hexdigest() != sha:
        raise ValueError(f"reference {engine_path} does not match the pinned SHA-256")


async def fetch_reference(url: str, client: httpx.AsyncClient | None = None) -> bytes:
    """Bounded download of one reference WAV."""
    own = client is None
    client = client or httpx.AsyncClient(timeout=_FETCH_TIMEOUT, follow_redirects=True)
    try:
        data = bytearray()
        async with client.stream("GET", url) as response:
            response.raise_for_status()
            async for chunk in response.aiter_bytes():
                data += chunk
                if len(data) > MAX_REFERENCE_BYTES:
                    raise ValueError("reference WAV exceeds 10 MiB")
        wav = bytes(data)
        if wav[:4] != b"RIFF" or wav[8:12] != b"WAVE":
            raise ValueError("reference is not a WAV file")
        return wav
    finally:
        if own:
            await client.aclose()


async def register_standin(
    moshi_voice_id: str, client: httpx.AsyncClient | None = None
) -> dict:
    """Clone one catalog Moshi voice's reference into Pocket. Idempotent:
    the worker reconciles the same ID and reference."""
    from bawthub.tts.moshi_embeddings import snapshot_repo
    from bawthub.tts.pocket_admin import register_reference
    from bawthub.tts.reference_trim import trim_leading_silence
    from bawthub.tts.settings.models import MoshiSettings
    from bawthub.tts.settings.store import get_store

    store = get_store()
    row = store.voice("moshi", moshi_voice_id)
    path = row.config.get("path_on_server") if row is not None else None
    if row is None or not isinstance(path, str) or not path:
        raise ValueError(f"{moshi_voice_id} is not a catalog Moshi voice")
    folder = store.get(MoshiSettings).voice_folder
    url = reference_url(folder, path)
    if url is None:
        raise ValueError(f"no published reference WAV for {path}")
    wav = await fetch_reference(url, client)
    verify_reference(folder, path, wav)
    data = trim_leading_silence(wav)
    receipt = await register_reference(
        standin_voice_id(path),
        f"{row.name} (Pocket stand-in)"[:128],
        f"Moshi stand-in: {snapshot_repo(folder)}/{path}"[:256],
        data,
    )
    return {"moshi_voice": moshi_voice_id, "path": path, **receipt}
