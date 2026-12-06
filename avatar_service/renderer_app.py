"""Upstream AVTR-1 renderer with BawtHub additions.

Differences from ``avtr1_renderer.api.app``:
- Output size comes from AVATAR_OUTPUT_SIZE (default 720x720, a portrait-friendly
  square for the chat overlay) instead of fixed landscape 1280x720.
- Custom portraits live in AVATAR_PORTRAITS_DIR and can be added at runtime with
  ``PUT /portraits/{avatar_id}`` (PNG/JPEG body). They are loaded at startup too.

Run: uvicorn avatar_service.renderer_app:app --host 127.0.0.1 --port 8000
"""

import asyncio
import gc
import logging
import os
import re
import time
from contextlib import asynccontextmanager
from pathlib import Path

import cv2
import numpy as np
from avtr1_renderer.api import app as upstream
from avtr1_renderer.pipeline import Pipeline
from fastapi import FastAPI, HTTPException, Request

from avatar_service import output_size

LOG = logging.getLogger("avatar_service.renderer")

PORTRAITS_DIR = Path(os.environ.get("AVATAR_PORTRAITS_DIR", "/data/portraits"))
_ID_RE = re.compile(r"^[a-z0-9][a-z0-9_-]{0,63}$")
_MAX_PORTRAIT_BYTES = 15 * 1024 * 1024
# Stock portraits to load (comma list). Each loaded avatar keeps ~17 MB of GPU
# tensors at 720x720, so only the ones actually offered are loaded.
STOCK_IDS = [s for s in os.environ.get("AVATAR_STOCK_IDS", "").split(",") if s.strip()]


def _release_gpu_cache() -> None:
    """Return freed torch/ORT memory to the driver so the GPU budget is real."""
    import torch

    gc.collect()
    torch.cuda.empty_cache()


def _make_loader():
    """An AvatarLoader wired like Pipeline.from_artifacts builds its own."""
    from avtr1_renderer.avatar_loader import AvatarLoader
    from avtr1_renderer.avtr1_artifact_manager import get_artifact_manager

    mgr = get_artifact_manager()
    out_h, out_w = output_size()
    mask_path = (
        mgr.get_artifact_path("pasteback_mask")
        if "pasteback_mask" in mgr._artifacts
        else None
    )
    return AvatarLoader(
        engine_files={
            name: mgr.get_artifact_path(name)
            for name in (
                "insightface_det",
                "landmark106",
                "landmark203",
                "appearance_extractor",
                "motion_extractor",
            )
        },
        mask_template_path=mask_path,
        out_h=out_h,
        out_w=out_w,
        max_dim=max(out_h, out_w),
    )


@asynccontextmanager
async def lifespan(app: FastAPI):
    from avtr1_renderer.avtr1_artifact_manager import get_artifact_manager

    t0 = time.monotonic()
    mgr = get_artifact_manager()
    stock_dir = Path(mgr.get_artifact_path("reference_frames"))
    available = [p.stem for p in sorted(stock_dir.glob("*.png"))]
    stock_ids = [i.strip() for i in STOCK_IDS if i.strip() in available] or available[
        :1
    ]

    pipeline, registry = Pipeline.from_artifacts(
        avatar_ids=stock_ids,
        portraits_dir=stock_dir,
        out_size=output_size(),
    )
    PORTRAITS_DIR.mkdir(parents=True, exist_ok=True)
    custom = sorted(PORTRAITS_DIR.glob("*.png"))
    if custom:
        # The loader's five ONNX sessions are only needed while loading a
        # portrait; keeping them resident costs GPU memory moshi needs.
        loader = _make_loader()
        for path in custom:
            try:
                registry[path.stem] = loader.load(path, avatar_id=path.stem)
            except Exception:
                LOG.exception("could not load custom portrait %s", path.name)
        del loader
    _release_gpu_cache()

    LOG.info(
        "Loaded %d avatars in %.1fs at %s",
        len(registry),
        time.monotonic() - t0,
        output_size(),
    )
    app.state.pipeline = pipeline
    app.state.registry = registry
    app.state.loader_lock = asyncio.Lock()
    mg = pipeline._motion_generator
    app.state.current_samples = mg.chunk_size * mg.frame_len
    app.state.future_samples = mg.future_size * mg.frame_len + mg.audio_shift
    app.state.health = upstream.CudaHealthChecker()
    async with upstream.keep_alive_worker():
        yield


app = FastAPI(lifespan=lifespan)
for route in upstream.app.router.routes:
    if getattr(route, "path", "") in ("/process-audio-v3", "/avatars", "/health"):
        app.router.routes.append(route)


@app.put("/portraits/{avatar_id}")
async def put_portrait(avatar_id: str, request: Request) -> dict[str, object]:
    """Store and load a portrait photo; replaces an existing one with the same id."""
    if not _ID_RE.match(avatar_id):
        raise HTTPException(400, "avatar id must be lowercase letters, digits, - or _")
    body = await request.body()
    if not body or len(body) > _MAX_PORTRAIT_BYTES:
        raise HTTPException(
            413 if body else 400, "portrait must be a non-empty image up to 15 MB"
        )
    img = cv2.imdecode(np.frombuffer(body, dtype=np.uint8), cv2.IMREAD_COLOR)
    if img is None:
        raise HTTPException(400, "portrait is not a readable image")

    PORTRAITS_DIR.mkdir(parents=True, exist_ok=True)
    final = PORTRAITS_DIR / f"{avatar_id}.png"
    tmp = PORTRAITS_DIR / f".{avatar_id}.tmp.png"
    cv2.imwrite(str(tmp), img)

    def load_once():
        loader = _make_loader()
        try:
            return loader.load(tmp, avatar_id=avatar_id)
        finally:
            del loader
            _release_gpu_cache()

    try:
        async with request.app.state.loader_lock:
            avatar = await asyncio.to_thread(load_once)
    except Exception as exc:
        tmp.unlink(missing_ok=True)
        LOG.warning("portrait %s rejected: %s", avatar_id, exc)
        raise HTTPException(422, f"no usable face found in the photo ({exc})") from exc
    tmp.replace(final)
    request.app.state.registry[avatar_id] = avatar
    return {"avatar_id": avatar_id, "ok": True}


@app.delete("/portraits/{avatar_id}")
async def delete_portrait(avatar_id: str, request: Request) -> dict[str, object]:
    if not _ID_RE.match(avatar_id):
        raise HTTPException(400, "bad avatar id")
    path = PORTRAITS_DIR / f"{avatar_id}.png"
    existed = path.exists()
    path.unlink(missing_ok=True)
    if existed:
        request.app.state.registry.pop(avatar_id, None)
    return {"avatar_id": avatar_id, "deleted": existed}
