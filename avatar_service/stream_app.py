"""WebRTC front of the avatar service (runs in the upstream streamer env).

- Loads the GPU renderer on demand and unloads it after AVATAR_IDLE_UNLOAD_SEC
  without a session, so the voice workers keep their VRAM when nobody watches.
- Refuses to load when the GPU has less than AVATAR_MIN_FREE_MB free.
- One browser session at a time; a new offer replaces the old session.
- Every route but /health needs `Authorization: Bearer <AVATAR_SERVICE_TOKEN>`,
  which only BawtHub's server sends.

Run: uvicorn avatar_service.stream_app:app --host 0.0.0.0 --port 8095
"""

import asyncio
import logging
import os
import re
import shlex
import subprocess
import time
from contextlib import asynccontextmanager
from typing import Literal

import httpx

# ---- upstream patches, applied before upstream modules read them ----------
from avaturn_live_streamer import constant
from fastapi import FastAPI, HTTPException, Request
from fastapi.responses import FileResponse
from pydantic import BaseModel

from avatar_service import output_size
from avatar_service.access import RequireToken

constant.VIDEO_RESOLUTION = output_size()

import aiortc.codecs.vpx as _vpx  # noqa: E402

# aiortc defaults VP8 to 500 kbps (max 1.5 Mbps), which smears a talking face.
# A LAN link carries far more; raise the floor and the ceiling.
_vpx.DEFAULT_BITRATE = int(os.environ.get("AVATAR_VIDEO_BITRATE", "3000000"))
_vpx.MIN_BITRATE = min(_vpx.DEFAULT_BITRATE, 1_000_000)
_vpx.MAX_BITRATE = max(
    _vpx.DEFAULT_BITRATE, int(os.environ.get("AVATAR_VIDEO_MAX_BITRATE", "5000000"))
)

from aiortc import (  # noqa: E402
    RTCConfiguration,
    RTCPeerConnection,
    RTCSessionDescription,
)
from avaturn_live_streamer.config import RendererConfig  # noqa: E402
from avaturn_live_streamer.event_bus import EventBus  # noqa: E402
from avaturn_live_streamer.events import Shutdown  # noqa: E402
from avaturn_live_streamer.localrtc import LocalRTC, LocalRTCWorklet  # noqa: E402
from avaturn_live_streamer.localrtc import worklet as _worklet_mod  # noqa: E402
from avaturn_live_streamer.renderer import create_renderer_client_registry  # noqa: E402
from avaturn_live_streamer.runner import run_stream  # noqa: E402
from avaturn_live_streamer.settings import get_config  # noqa: E402
from avaturn_live_streamer.types import (  # noqa: E402
    BackgroundId,
    PixelFormat,
    RendererAvatarId,
)
from avaturn_live_streamer.worklets.delayed_event import (  # noqa: E402
    run_delayed_event_worklet,
)
from avaturn_live_streamer.worklets.rendering import RenderingWorklet  # noqa: E402
from avaturn_live_streamer.worklets.timeout import TimeoutWorklet  # noqa: E402

from avatar_service.push_engine import PushEngine  # noqa: E402

_worklet_mod.VIDEO_RESOLUTION = constant.VIDEO_RESOLUTION

LOG = logging.getLogger("avatar_service.stream")

RENDERER_URL = os.environ.get("AVATAR_RENDERER_URL", "http://127.0.0.1:8000")
RENDERER_CMD = shlex.split(
    os.environ.get(
        "AVATAR_RENDERER_CMD",
        "python -m uvicorn avatar_service.renderer_app:app --host 127.0.0.1 --port 8000",
    )
)
IDLE_UNLOAD_SEC = float(os.environ.get("AVATAR_IDLE_UNLOAD_SEC", "300"))
MIN_FREE_MB = int(os.environ.get("AVATAR_MIN_FREE_MB", "4400"))
RENDERER_START_TIMEOUT = float(os.environ.get("AVATAR_RENDERER_START_TIMEOUT", "180"))
SESSION_IDLE_SEC = int(os.environ.get("AVATAR_SESSION_IDLE_SEC", "900"))
SESSION_MAX_SEC = int(os.environ.get("AVATAR_SESSION_MAX_SEC", "7200"))
DEFAULT_BACKGROUND = os.environ.get("AVATAR_DEFAULT_BACKGROUND", "plain_white")

os.environ.setdefault("RENDERERS__RENDERERS__AVTRN-1__MODE", "single")
os.environ.setdefault("RENDERERS__RENDERERS__AVTRN-1__LB_OR_INSTANCE_URL", RENDERER_URL)


GPU_FREE_CACHE_SEC = 5.0
_gpu_free: tuple[float, int | None] | None = None


async def gpu_free_mb(max_age: float = 0.0) -> int | None:
    """Free GPU memory, read off the event loop so a slow query can't stall video."""
    global _gpu_free
    if _gpu_free is not None and time.monotonic() - _gpu_free[0] < max_age:
        return _gpu_free[1]
    free = await asyncio.to_thread(_query_gpu_free_mb)
    _gpu_free = (time.monotonic(), free)
    return free


def _query_gpu_free_mb() -> int | None:
    try:
        out = subprocess.run(
            ["nvidia-smi", "--query-gpu=memory.free", "--format=csv,noheader,nounits"],
            capture_output=True,
            text=True,
            timeout=5,
            check=True,
        ).stdout
        return int(out.split()[0])
    except Exception:
        return None


RendererState = Literal["stopped", "starting", "ready", "failed"]


class Renderer:
    """Owns the renderer subprocess and its load/unload lifecycle."""

    def __init__(self) -> None:
        self.proc: subprocess.Popen[bytes] | None = None
        self.state: RendererState = "stopped"
        self.error: str | None = None
        self.last_used = time.monotonic()
        self.loaded_at: float | None = None
        self._lock = asyncio.Lock()

    async def _healthy(self) -> bool:
        try:
            async with httpx.AsyncClient(timeout=3.0) as http:
                return (await http.get(f"{RENDERER_URL}/health")).status_code == 200
        except httpx.HTTPError:
            return False

    async def ensure_ready(self) -> None:
        self.last_used = time.monotonic()
        async with self._lock:
            if (
                self.proc is not None
                and self.proc.poll() is None
                and await self._healthy()
            ):
                self.state = "ready"
                return
            await self._stop_locked()
            free = await gpu_free_mb()
            if free is not None and free < MIN_FREE_MB:
                self.state, self.error = (
                    "failed",
                    f"GPU has {free} MB free, needs {MIN_FREE_MB} MB",
                )
                raise HTTPException(503, self.error)
            self.state, self.error = "starting", None
            LOG.info("starting renderer: %s", RENDERER_CMD)
            self.proc = subprocess.Popen(RENDERER_CMD)
            deadline = time.monotonic() + RENDERER_START_TIMEOUT
            while time.monotonic() < deadline:
                if self.proc.poll() is not None:
                    break
                if await self._healthy():
                    self.state, self.loaded_at = "ready", time.monotonic()
                    self.last_used = time.monotonic()
                    return
                await asyncio.sleep(1.0)
            code = self.proc.poll()
            await self._stop_locked()
            self.state = "failed"
            self.error = (
                f"renderer exited with {code}"
                if code is not None
                else "renderer start timed out"
            )
            raise HTTPException(503, self.error)

    async def stop(self) -> None:
        async with self._lock:
            await self._stop_locked()

    async def _stop_locked(self) -> None:
        proc, self.proc = self.proc, None
        if proc is not None and proc.poll() is None:
            proc.terminate()
            try:
                await asyncio.to_thread(proc.wait, 20)
            except subprocess.TimeoutExpired:
                proc.kill()
                await asyncio.to_thread(proc.wait)
        if self.state != "failed":
            self.state = "stopped"
        self.loaded_at = None


class Session:
    def __init__(self, sid: str, pc: RTCPeerConnection, engine: PushEngine) -> None:
        self.sid = sid
        self.pc = pc
        self.engine = engine
        self.started = time.monotonic()
        self.task: asyncio.Task[None] | None = None


renderer = Renderer()
_session: Session | None = None
_session_lock = asyncio.Lock()
_counter = 0


async def _stop_session() -> None:
    global _session
    sess, _session = _session, None
    if sess is None:
        return
    sess.engine.close()
    if sess.task is not None and not sess.task.done():
        sess.task.cancel()
        try:
            await sess.task
        except (asyncio.CancelledError, Exception):
            pass
    await sess.pc.close()


async def _run_session(
    sess: Session, peer: LocalRTC, avatar_id: str, background: str
) -> None:
    registry = create_renderer_client_registry(get_config().renderers)
    cfg = RendererConfig(
        avatar_id=RendererAvatarId(avatar_id),
        background_id=BackgroundId(background),
        pixel_format=PixelFormat.YUV_I420,
        model="avtrn-1",
    )
    done = asyncio.Event()

    async def _watch_shutdown(bus: EventBus, _clocks) -> None:
        async with bus.subscribe(Shutdown) as sub:
            bus.ready()
            await sub.get_next()
            done.set()

    try:
        await run_stream(
            RenderingWorklet(registry, cfg).run,
            LocalRTCWorklet(peer, cfg.pixel_format).run,
            run_delayed_event_worklet,
            sess.engine.run,
            TimeoutWorklet(SESSION_IDLE_SEC, SESSION_MAX_SEC).run,
            _watch_shutdown,
        )
    except Exception:
        LOG.exception("avatar session %s failed", sess.sid)
    finally:
        renderer.last_used = time.monotonic()
        await peer.close()


async def _idle_unloader() -> None:
    while True:
        await asyncio.sleep(15)
        if (
            _session is not None
            and _session.task is not None
            and not _session.task.done()
        ):
            renderer.last_used = time.monotonic()
            continue
        if (
            renderer.state == "ready"
            and time.monotonic() - renderer.last_used > IDLE_UNLOAD_SEC
        ):
            LOG.info("unloading idle renderer")
            await renderer.stop()


@asynccontextmanager
async def lifespan(_app: FastAPI):
    task = asyncio.create_task(_idle_unloader())
    try:
        yield
    finally:
        task.cancel()
        await _stop_session()
        await renderer.stop()


app = FastAPI(lifespan=lifespan)
app.add_middleware(RequireToken, token=os.environ.get("AVATAR_SERVICE_TOKEN", ""))


@app.get("/health")
async def health() -> dict[str, object]:
    sess = _session
    active = sess is not None and sess.task is not None and not sess.task.done()
    return {
        "ok": True,
        "renderer": renderer.state,
        "renderer_error": renderer.error,
        "session_active": active,
        "gpu_free_mb": await gpu_free_mb(max_age=GPU_FREE_CACHE_SEC),
        "min_free_mb": MIN_FREE_MB,
        "output_size": list(output_size()),
        "license": "AVTR-1 weights and code: PolyForm Noncommercial 1.0.0",
    }


@app.post("/warm")
async def warm() -> dict[str, object]:
    await renderer.ensure_ready()
    return {"renderer": renderer.state}


@app.get("/avatars")
async def avatars() -> dict[str, object]:
    await renderer.ensure_ready()
    async with httpx.AsyncClient(timeout=10.0) as http:
        r = await http.get(f"{RENDERER_URL}/avatars")
    return r.json()


PORTRAITS_DIR = os.environ.get("AVATAR_PORTRAITS_DIR", "/data/portraits")


def _portrait_path(avatar_id: str) -> str:
    if not re.fullmatch(r"[a-z0-9][a-z0-9_-]{0,63}", avatar_id):
        raise HTTPException(400, "bad avatar id")
    return os.path.join(PORTRAITS_DIR, f"{avatar_id}.png")


@app.get("/portraits/{avatar_id}.png")
async def get_portrait(avatar_id: str) -> FileResponse:
    """The stored portrait; served from disk so it works with the renderer unloaded."""
    path = _portrait_path(avatar_id)
    if not os.path.isfile(path):
        raise HTTPException(404, "no portrait")
    return FileResponse(path, media_type="image/png")


@app.put("/portraits/{avatar_id}")
async def put_portrait(avatar_id: str, request: Request) -> dict[str, object]:
    body = await request.body()
    await renderer.ensure_ready()
    async with httpx.AsyncClient(timeout=120.0) as http:
        r = await http.put(f"{RENDERER_URL}/portraits/{avatar_id}", content=body)
    if r.status_code >= 400:
        raise HTTPException(r.status_code, r.json().get("detail", r.text))
    return r.json()


@app.delete("/portraits/{avatar_id}")
async def delete_portrait(avatar_id: str) -> dict[str, object]:
    path = _portrait_path(avatar_id)
    if renderer.proc is None or renderer.proc.poll() is not None:
        # Nothing has it loaded, so there is no model to start: remove the file.
        existed = os.path.isfile(path)
        if existed:
            os.unlink(path)
        return {"avatar_id": avatar_id, "deleted": existed}
    await renderer.ensure_ready()
    async with httpx.AsyncClient(timeout=30.0) as http:
        r = await http.delete(f"{RENDERER_URL}/portraits/{avatar_id}")
    if r.status_code >= 400:
        raise HTTPException(r.status_code, r.text)
    return r.json()


class OfferBody(BaseModel):
    sdp: str
    type: Literal["offer"]
    avatar_id: str
    background_id: str | None = None


@app.post("/offer")
async def offer(body: OfferBody) -> dict[str, str]:
    global _session, _counter
    avatar_id = body.avatar_id.strip()
    if not avatar_id:
        raise HTTPException(400, "avatar_id is required")
    await renderer.ensure_ready()
    async with httpx.AsyncClient(timeout=10.0) as http:
        known = (await http.get(f"{RENDERER_URL}/avatars")).json().get("avatars", [])
    if avatar_id not in known:
        raise HTTPException(
            404, f"unknown avatar {avatar_id!r}; upload its portrait first"
        )

    async with _session_lock:
        await _stop_session()
        _counter += 1
        sid = f"s{_counter}"
        engine = PushEngine(sid)
        # LAN service: host candidates are enough, no STUN/TURN round trips.
        pc = RTCPeerConnection(configuration=RTCConfiguration(iceServers=[]))
        peer = LocalRTC(pc)

        @pc.on("datachannel")
        def _on_channel(channel) -> None:
            channel.on("message", engine.feed)

        await pc.setRemoteDescription(
            RTCSessionDescription(sdp=body.sdp, type=body.type)
        )
        answer = await pc.createAnswer()
        await pc.setLocalDescription(answer)
        sess = Session(sid, pc, engine)
        sess.task = asyncio.create_task(
            _run_session(
                sess, peer, avatar_id, body.background_id or DEFAULT_BACKGROUND
            )
        )
        _session = sess
        local = pc.localDescription
        return {"sdp": local.sdp, "type": local.type, "session_id": sid}


@app.post("/session/stop")
async def session_stop(session_id: str | None = None) -> dict[str, bool]:
    """Stop the active session; with an id, only if it is still the current one."""
    async with _session_lock:
        if session_id and (_session is None or _session.sid != session_id):
            return {"ok": True, "stopped": False}
        await _stop_session()
    return {"ok": True, "stopped": True}
