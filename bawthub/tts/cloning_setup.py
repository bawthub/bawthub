"""Owner-guided Pocket voice cloning setup (TASK-2664).

Admin routes under /v1/tts/admin/pocket/cloning, proxied to the owner as
/api/voice/cloning. The owner's Hugging Face token passes through once to
Pocket, which checks it live and stores it privately; it is never echoed,
logged or kept here. Each change marks llm-bawt's ``voice_cloning`` state
topic so open UIs refetch the status; during a model download, progress is
marked at most once a second.
"""

import asyncio
import contextlib
import logging
import time

import httpx
import numpy as np
from fastapi import APIRouter, Request
from fastapi.responses import JSONResponse, Response

from bawthub.constants import LLM_SERVER
from bawthub.llm_client import client
from bawthub.tts import pocket_admin
from bawthub.tts.render_route import pcm_to_wav

log = logging.getLogger(__name__)
router = APIRouter(prefix="/pocket/cloning")

PREVIEW_TEXT = "Hi, I'm Alba. Your voice cloning is set up and ready."
TOKEN_FAILURES = {"invalid_token": 422, "terms_not_accepted": 422, "network": 502}
_watch: asyncio.Task | None = None
# A token save/removal restarts Pocket; while it is away, report that instead of
# "not installed". Monotonic deadline, process-local.
RESTART_GRACE_SECONDS = 180.0
_restart_until = 0.0


def public_status(pocket: dict | None) -> dict:
    """The contract shape the UI reads, from Pocket's own status."""
    if pocket is None:
        restarting = time.monotonic() < _restart_until
        return {
            "pocket_installed": restarting,
            "restarting": restarting,
            "mode": None,
            "cloning_available": False,
            "token_present": False,
            "alba_ready": False,
            "download": {"state": "idle", "bytes": 0, "total": None, "error": None},
        }
    error = pocket.get("error")
    if pocket.get("restarting"):
        state = "restarting"
    elif pocket.get("loading") == "cloning":
        state = "downloading"
    elif pocket.get("cloning_available"):
        state = "ready"
    elif error and pocket.get("token_present"):
        state = "error"
    else:
        state = "idle"
    return {
        "pocket_installed": True,
        # Only the old process shutting down; a loading worker shows progress.
        "restarting": bool(pocket.get("restarting")),
        "mode": pocket.get("mode"),
        "cloning_available": bool(pocket.get("cloning_available")),
        "token_present": bool(pocket.get("token_present")),
        "alba_ready": bool(pocket.get("alba_ready")),
        "download": {
            "state": state,
            "bytes": int(pocket.get("downloaded_bytes") or 0),
            "total": pocket.get("total_bytes"),
            "error": error if state == "error" else None,
        },
    }


async def pocket_status() -> dict | None:
    try:
        async with pocket_admin.pocket_client() as client:
            response = await client.get("/v1/cloning", timeout=5)
            response.raise_for_status()
            return response.json()
    except (httpx.HTTPError, ValueError):
        return None


async def mark_changed() -> None:
    """Never fails the caller: the UI also refetches on resync."""
    try:
        async with client(5, base_url=LLM_SERVER) as http:
            await http.post("/v1/state/voice-cloning")
    except httpx.HTTPError:
        log.debug("voice_cloning mark failed", exc_info=True)


async def _follow_switch() -> None:
    """Mark changes (≤1/s) through Pocket's restart and model load, then the result."""
    last = None
    for _ in range(3600):
        await asyncio.sleep(1)
        status = await pocket_status()
        snapshot = public_status(status)
        if snapshot != last:
            last = snapshot
            await mark_changed()
        settled = status is not None and not (
            status.get("loading") or status.get("restarting")
        )
        if settled:
            await refresh_receipts()
            from bawthub.tts import house_voices

            await house_voices.ensure_registered()
            return
        if status is None and time.monotonic() >= _restart_until:
            return


async def refresh_receipts() -> None:
    """A mode switch re-issues worker receipts; store them (TASK-2894).

    Never fails the watcher: the provider also refreshes once when it meets a
    stale receipt."""
    try:
        async with pocket_admin.pocket_client() as client:
            result = await pocket_admin.refresh_receipts(client)
    except Exception:
        log.warning("Pocket receipt refresh after mode switch failed", exc_info=True)
        return
    if result["updated"] or result["unavailable"]:
        log.info(
            "Pocket receipts after mode switch: updated=%s unavailable=%s",
            result["updated"],
            result["unavailable"],
        )


def follow_switch() -> None:
    global _watch, _restart_until
    _restart_until = time.monotonic() + RESTART_GRACE_SECONDS
    # Each accepted change gets a fresh watcher: an older one may already hold a
    # settled snapshot from before this change and would stop too early.
    if _watch is not None and not _watch.done():
        _watch.cancel()
    _watch = asyncio.create_task(_follow_switch())


@router.get("")
async def get_status():
    global _watch
    status = await pocket_status()
    if status and status.get("loading") and (_watch is None or _watch.done()):
        _watch = asyncio.create_task(_follow_switch())
    return public_status(status)


@router.post("/token")
async def save_token(request: Request):
    # Parsed by hand: a validation error must never echo the submitted token.
    try:
        body = await request.json()
    except ValueError:
        body = None
    token = body.get("token") if isinstance(body, dict) else None
    if not isinstance(token, str) or not 0 < len(token) <= 256:
        return JSONResponse({"result": "invalid_token"}, status_code=422)
    try:
        async with pocket_admin.pocket_client() as client:
            response = await client.post("/v1/token", json={"token": token}, timeout=60)
            response.raise_for_status()
            result = response.json()
    except (httpx.HTTPError, ValueError):
        return JSONResponse({"result": "pocket_unavailable"}, status_code=503)
    if not result.get("ok"):
        reason = result.get("reason")
        return JSONResponse(
            {"result": reason}, status_code=TOKEN_FAILURES.get(reason, 502)
        )
    await mark_changed()
    follow_switch()
    return {"result": "ok"}


@router.delete("/token")
async def delete_token():
    try:
        async with pocket_admin.pocket_client() as client:
            response = await client.delete("/v1/token", timeout=10)
            response.raise_for_status()
    except httpx.HTTPError:
        return JSONResponse({"result": "pocket_unavailable"}, status_code=503)
    await mark_changed()
    follow_switch()
    return public_status(await pocket_status())


@router.post("/preview")
async def preview() -> Response:
    """Alba speaking through whatever mode Pocket is serving."""
    try:
        async with pocket_admin.pocket_client() as client:
            response = await client.post(
                "/v1/synthesize",
                json={"voice_id": "alba", "text": PREVIEW_TEXT},
                timeout=120,
            )
    except httpx.HTTPError:
        return JSONResponse({"result": "pocket_unavailable"}, status_code=503)
    if response.status_code != 200:
        return JSONResponse({"result": "alba_unavailable"}, status_code=503)
    with contextlib.suppress(ValueError):
        rate = int(response.headers.get("x-audio-sample-rate", ""))
        audio = np.frombuffer(response.content, dtype="<f4")
        if (
            response.headers.get("x-audio-format") == "pcm_f32le"
            and not len(response.content) % 4
            and audio.size
            and 8000 <= rate <= 96000
        ):
            return Response(pcm_to_wav(audio, rate), media_type="audio/wav")
    return JSONResponse({"result": "malformed_audio"}, status_code=502)
