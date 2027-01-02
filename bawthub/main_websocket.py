import asyncio
import base64
import io
import json
import logging
import uuid
import wave
from contextlib import asynccontextmanager
from datetime import UTC, datetime
from functools import partial
from typing import Annotated, Any, NoReturn

import httpx
import numpy as np
import requests
from fastapi import (
    FastAPI,
    HTTPException,
    WebSocket,
    WebSocketDisconnect,
    status,
)
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import HTMLResponse, JSONResponse, StreamingResponse
from fastapi.websockets import WebSocketState
from pydantic import BaseModel, Field, TypeAdapter, ValidationError, computed_field
from starlette.requests import Request

import bawthub.openai_realtime_api_events as ora
from bawthub import engine_watch
from bawthub.bot_profile import call_bot_profile, is_private, usual_speaker
from bawthub.call_switch import router as call_switch_router
from bawthub.call_windows import router as call_windows_router
from bawthub.constants import (
    LLM_SERVER,
    SAMPLE_RATE,
    STT_FALLBACK_SERVER,
    STT_PROVIDER,
    STT_SERVER,
    TTS_SERVER,
)
from bawthub.exceptions import (
    MissingServiceAtCapacity,
    MissingServiceTimeout,
    MissingServiceUnavailable,
    WebSocketClosedError,
    iter_leaf_exceptions,
    make_ora_error,
)
from bawthub.handler import BawtHubHandler
from bawthub.llm_client import sync_client
from bawthub.log_format import configure_voice_logging, log_probe_state
from bawthub.page_place import place_of
from bawthub.proxy_auth import VOICE_USER_HEADER, ProxyTokenMiddleware
from bawthub.service_discovery import async_ttl_cached
from bawthub.stream_types import audio_to_float32
from bawthub.stt.dictation_route import router as stt_dictation_router
from bawthub.stt.opus_input import OpusInput, float32_to_pcm16, pcm16_to_float32
from bawthub.tts import call_follow, get_registry, initialize_registry
from bawthub.tts import restart as tts_restart
from bawthub.tts.base_provider import TTSProviderError
from bawthub.tts.catalog_route import router as tts_catalog_router
from bawthub.tts.chat_route import router as tts_chat_router
from bawthub.tts.chat_tts_driver import router as tts_chat_turns_router
from bawthub.tts.idle_sleep import get_tts_power
from bawthub.tts.moshi_server import check_moshi_server, moshi_server
from bawthub.tts.opus_output import OpusOutput
from bawthub.tts.response_audio import retry_forever
from bawthub.tts.settings import AzureSettings, AzureVoiceConfig, get_store, moshi_toml
from bawthub.tts.settings.admin_routes import router as tts_settings_router
from bawthub.tts.settings.models import MAX_SPEED, MIN_SPEED
from bawthub.tts.utterance import (
    STREAM_WAIT_S,
    VoiceUnavailableError,
    select_voice_template,
    stream_utterance,
)
from bawthub.tts.voice_level import level_clip
from bawthub.voice_sessions import (
    BOT_GONE_REASON,
    AdmissionDenied,
    voice_sessions,
)
from bawthub.voice_sessions import (
    router as voice_sessions_router,
)
from bawthub.websocket_utils import ws_to_http


@asynccontextmanager
async def _lifespan(app: FastAPI):
    """FastAPI lifespan hook — prime the TTS provider registry's voice
    catalogs at startup so the first /v1/tts/voices request doesn't pay the
    cold-cache cost.

    Best-effort: failures are logged inside `initialize_registry` and do not
    block the app from coming up.
    """
    try:
        await initialize_registry()
    except Exception as exc:  # pragma: no cover - defensive
        logger.warning("TTS registry init failed during startup: %r", exc)
    # tts.toml is generated from the DB (TASK-946); make sure the file the
    # tts container reads matches stored settings (fresh clone / manual edit).
    try:
        moshi_toml.write_if_changed(get_store().snapshot(fresh=True).settings["moshi"])  # type: ignore[arg-type]
    except Exception as exc:
        logger.warning("Could not render tts.toml from TTS settings: %r", exc)
    # TASK-1678: idle sleep / wake-on-use. Adopt "asleep" if TTS was already
    # stopped before this backend started; the watcher is inert while the
    # idle_sleep_minutes setting is 0.
    power = get_tts_power()
    try:
        await power.sync_from_gpu()
    except Exception as exc:  # pragma: no cover - defensive
        logger.warning("Could not read the GPU owner at startup: %r", exc)
    power.start()
    # TASK-3563: clone the bundled BawtHub voices into Pocket if it can clone.
    from bawthub.tts import house_voices

    try:
        house_voices.ensure_moshi_mixes(get_store())
    except Exception as exc:
        logger.warning("Could not seed the BawtHub Moshi mixes: %r", exc)
    house_task = asyncio.create_task(house_voices.ensure_registered())
    audio_task = asyncio.create_task(retry_forever())
    try:
        yield
    finally:
        house_task.cancel()
        audio_task.cancel()
        power.stop()


# Every request to llm-bawt carries this service's API key (llm-bawt TASK-2380).

app = FastAPI(lifespan=_lifespan)
# Chat streaming voice — ws /v1/tts/chat (TASK-262).
app.include_router(tts_chat_router)
# TTS settings + curated voices admin API (TASK-946).
app.include_router(tts_settings_router)
# Multi-provider catalog and picker curation.
app.include_router(tts_catalog_router)
# Server-owned per-turn chat voice — ws /v1/tts/chat/turns (TASK-457).
# Subscribes to llm-bawt's unified SSE stream and drives one paced Moshi
# session per turn. Runs alongside the legacy endpoint during cutover.
app.include_router(tts_chat_turns_router)
# Operator-only realtime voice admission and live session status.
app.include_router(voice_sessions_router)
# One call shared by the avatar window and the browser: ws /v1/calls/windows.
app.include_router(call_windows_router)
app.include_router(call_switch_router)
app.include_router(stt_dictation_router)

logger = logging.getLogger(__name__)
logger.setLevel(logging.INFO)
configure_voice_logging()

# We prefer to scale this by running more instances of the server than having a single
# server handle more. This is to avoid the GIL.
MAX_CLIENTS = 4
SEMAPHORE = asyncio.Semaphore(MAX_CLIENTS)

PROFILE_ACTIVE = False
_last_profile = None
_current_profile = None
_tts_restart_operations: dict[str, dict] = {}
_tts_latest_restart_operation_id: str | None = None
# Running restart tasks, so a status read can wait for the end (TASK-2109).
_tts_restart_tasks: dict[str, asyncio.Task] = {}
TTS_RESTART_MAX_WAIT_SEC = 30.0

ClientEventAdapter = TypeAdapter(
    Annotated[ora.ClientEvent, Field(discriminator="type")]
)

TTS_RESTART_TIMEOUT_SEC = 180.0
TTS_RESTART_POLL_SEC = 2.0

# Allow CORS for local development
CORS_ALLOW_ORIGINS = ["http://localhost", "http://localhost:3000"]
app.add_middleware(
    CORSMiddleware,
    allow_origins=CORS_ALLOW_ORIGINS,
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)
# Added last so it runs outermost: require the Hono proxy credential when
# BAWTHUB_VOICE_REQUIRE_PROXY_TOKEN_FILE is set (TASK-2235).
app.add_middleware(ProxyTokenMiddleware)


@app.get("/")
def root():
    return {"message": "You've reached the BawtHub backend server."}


if PROFILE_ACTIVE:

    @app.get("/profile")
    def profile():
        if _last_profile is None:
            return HTMLResponse("<body>No last profiler saved</body>")
        else:
            return HTMLResponse(_last_profile.output_html())  # type: ignore


def _check_server_status(server_url: str, headers: dict | None = None) -> bool:
    """Check if the server is up by sending a GET request."""
    try:
        with sync_client(2, follow_redirects=True) as client:
            response = client.get(server_url, headers=headers or {})
        ok = response.status_code == 200
        log_probe_state(logger, server_url, ok, f"status={response.status_code}")
        return ok
    except (httpx.HTTPError, httpx.InvalidURL) as e:
        log_probe_state(logger, server_url, False, f"error={type(e).__name__}")
        return False


async def debug_running_tasks():
    while True:
        if logger.isEnabledFor(logging.DEBUG):
            tasks = asyncio.all_tasks()
            logger.debug("Running tasks: %d", len(tasks))
            for task in tasks:
                logger.debug("  Task: %s - %s", task.get_name(), task.get_coro())
        await asyncio.sleep(5)


class HealthStatus(BaseModel):
    tts_up: bool
    stt_up: bool
    llm_up: bool
    # TASK-1678: awake | sleeping | asleep | waking. While not awake Moshi TTS
    # is down on purpose (tts_up false) and wakes on the next real use.
    tts_power: str = "awake"
    # The last failed sleep or wake, cleared by the next success.
    tts_power_error: str | None = None
    # TASK-4894: why an engine that still answers counts as down.
    tts_fault: str | None = None
    stt_fault: str | None = None
    # TASK-3208: every registered TTS provider's last-known health
    # ({name, configured, healthy}), so the pushed health verdict carries
    # what the chat used to re-read from /v1/tts/providers.
    tts_providers: list[dict[str, Any]] = Field(default_factory=list)

    def _provider_checks(self) -> list[dict[str, Any]]:
        """One `tts.<provider>` child per configured provider. A failing one is
        degraded, not down: the pipeline still speaks with the others. Moshi
        asleep on purpose reads ok + asleep, as the `tts` child does."""
        checks: list[dict[str, Any]] = []
        for provider in self.tts_providers:
            name = str(provider.get("name") or "")
            if not name or not provider.get("configured"):
                continue
            if provider.get("healthy"):
                checks.append(
                    {
                        "name": f"tts.{name}",
                        "status": "ok",
                        "reason": None,
                        "asleep": False,
                    }
                )
            elif provider.get("paused"):
                # TASK-3669: an external pause (e.g. an exhausted cloud quota)
                # that clears on its own; the provider stays out of routing.
                checks.append(
                    {
                        "name": f"tts.{name}",
                        "status": "ok",
                        "reason": str(provider.get("detail") or "Paused"),
                        "asleep": False,
                    }
                )
            elif name == "moshi" and self._tts_check().get("asleep"):
                checks.append(
                    {
                        "name": f"tts.{name}",
                        "status": "ok",
                        "reason": "Asleep; wakes on next use",
                        "asleep": True,
                    }
                )
            else:
                checks.append(
                    {
                        "name": f"tts.{name}",
                        "status": "degraded",
                        "reason": f"{name} TTS not responding",
                        "asleep": False,
                    }
                )
        return checks

    def _tts_check(self) -> dict[str, Any]:
        """TASK-2327: the TTS verdict, sleep included. Asleep on purpose is
        healthy; down while awake, or a failed wake, is not."""
        error = self.tts_power_error
        if self.tts_up:
            if error:
                return {
                    "name": "tts",
                    "status": "degraded",
                    "reason": error,
                    "asleep": False,
                }
            return {"name": "tts", "status": "ok", "reason": None, "asleep": False}
        if self.tts_power in ("sleeping", "waking") or (
            self.tts_power == "asleep" and not error
        ):
            reason = {
                "sleeping": "Going to sleep; wakes on next use",
                "asleep": "Asleep; wakes on next use",
                "waking": "Waking up",
            }[self.tts_power]
            return {"name": "tts", "status": "ok", "reason": reason, "asleep": True}
        reason = self.tts_fault or (
            f"TTS could not wake: {error}"
            if error
            else f"TTS not responding while {self.tts_power}"
        )
        return {"name": "tts", "status": "down", "reason": reason, "asleep": False}

    @computed_field
    @property
    def ok(self) -> bool:
        return self.stt_up and self.llm_up and self._tts_check()["status"] != "down"

    @computed_field
    @property
    def checks(self) -> list[dict[str, Any]]:
        """Per-component verdicts in the health-check `checks` convention."""

        def up(name: str, value: bool, fault: str | None = None) -> dict[str, Any]:
            return {
                "name": name,
                "status": "ok" if value else "down",
                "reason": None if value else fault or f"{name.upper()} not responding",
                "asleep": False,
            }

        return [
            up("stt", self.stt_up, self.stt_fault),
            up("llm", self.llm_up),
            self._tts_check(),
            *self._provider_checks(),
        ]

    @computed_field
    @property
    def realtime_ready(self) -> bool:
        # The voice is selected by session.update, after socket admission.
        # Moshi TTS telemetry cannot veto CPU/cloud TTS or text-only output.
        # STT still requires the GPU; its admission/lease guards remain intact.
        # Without a recognizer, whether the bot has a live voice decides.
        return (self.stt_up or not STT_SERVER) and self.llm_up


class TtsRestartOperation(BaseModel):
    id: str
    status: str
    created_at: str
    started_at: str | None = None
    finished_at: str | None = None
    message: str | None = None
    logs: list[str] = Field(default_factory=list)


def _now_iso() -> str:
    return datetime.now(UTC).isoformat()


def _detect_tts_mode() -> tuple[str, str]:
    """Return mode + source.

    mode: py/tts/unknown
    source: runtime/config/fallback
    """
    modules_url = moshi_server().http_url + "/api/modules_info"
    try:
        response = requests.get(modules_url, timeout=2)
        if response.status_code == 200:
            payload = response.json()
            if isinstance(payload, list):
                for module in payload:
                    if not isinstance(module, dict):
                        continue
                    if module.get("path") != "/api/tts_streaming":
                        continue
                    module_type = str(module.get("type", "")).lower()
                    if module_type in {"py", "tts"}:
                        return module_type, "runtime"
    except requests.RequestException:
        logger.debug("Could not read /api/modules_info from TTS server")

    # tts.toml is rendered by us with a fixed module type.
    return moshi_toml.MODULE_TYPE.lower(), "config"


def _append_restart_log(operation: dict, line: str) -> None:
    logs = operation.setdefault("logs", [])
    logs.append(line)
    if len(logs) > 200:
        del logs[: len(logs) - 200]


async def _run_tts_restart(operation_id: str) -> None:
    operation = _tts_restart_operations.get(operation_id)
    if operation is None:
        return

    operation["status"] = "running"
    operation["started_at"] = _now_iso()
    health_url = ws_to_http(TTS_SERVER) + "/api/build_info"

    async def healthy() -> bool:
        return await asyncio.to_thread(_check_server_status, health_url)

    loop = asyncio.get_running_loop()
    try:
        await tts_restart.run_restart(
            operation,
            client=tts_restart.RestartClient(),
            healthy=healthy,
            pacing=tts_restart.Pacing(
                timeout_s=TTS_RESTART_TIMEOUT_SEC,
                poll_s=TTS_RESTART_POLL_SEC,
                clock=loop.time,
            ),
            log=lambda line: _append_restart_log(operation, line),
        )
    except Exception as exc:
        # A restart may already be in flight in llm-bawt: not proven either way.
        logger.exception("TTS restart operation %s crashed", operation_id)
        operation["status"] = "uncertain"
        operation["message"] = (
            f"TTS restart tracking failed ({type(exc).__name__}); check llm-bawt ops jobs."
        )
    operation["finished_at"] = _now_iso()


async def check_stt_health() -> tuple[bool, str | None]:
    """Whether speech can be heard, and what is wrong with a stuck engine."""
    servers = [url for url in (STT_SERVER, STT_FALLBACK_SERVER) if url]
    results = await asyncio.gather(
        *(
            asyncio.to_thread(_check_server_status, ws_to_http(url) + "/api/build_info")
            for url in servers
        )
    )
    fault = None
    if STT_SERVER and STT_PROVIDER == "moshi":
        metrics = (
            await asyncio.to_thread(engine_watch.read_metrics, ws_to_http(STT_SERVER))
            if results[0]
            else None
        )
        if engine_watch.stt_watch.note(metrics):
            results[0] = False
            fault = engine_watch.STT_STUCK
    return any(results), fault


async def check_moshi_tts_health() -> tuple[bool, str | None]:
    """Whether Moshi answers and, while awake, still makes sound."""
    url = (await asyncio.to_thread(moshi_server)).http_url
    up = await asyncio.to_thread(_check_server_status, url + "/api/build_info")
    awake = up and get_tts_power().state == "awake"
    metrics = await asyncio.to_thread(engine_watch.read_metrics, url) if awake else None
    if engine_watch.tts_watch.note(metrics):
        return False, engine_watch.TTS_STUCK
    return up, None


@partial(async_ttl_cached, ttl_sec=0.5)
async def _get_health(
    _none: None,
):  # dummy param _none because caching function expects a single param as cache key.
    async with asyncio.TaskGroup() as tg:
        tts_up = tg.create_task(check_moshi_tts_health())
        stt_up = tg.create_task(check_stt_health())
        llm_up = tg.create_task(
            asyncio.to_thread(
                _check_server_status,
                ws_to_http(LLM_SERVER) + "/v1/models",
            )
        )
        tts_up_res, tts_fault = await tts_up
        stt_up_res, stt_fault = await stt_up
        llm_up_res = await llm_up

    power = get_tts_power()
    if tts_up_res:
        power.note_listening()
    # TASK-2449: with an explicit non-Moshi default (a Pocket tenant), TTS
    # health is that provider's; Moshi's URL and sleep state don't apply.
    registry = get_registry()
    default_up = await registry.default_provider_health()
    # TASK-3208: probes are TTL-cached per provider (HEALTH_TTL_SEC); a broken
    # registry never fails the pipeline verdict, it just reports no providers.
    try:
        tts_providers = [
            {
                "name": s.name,
                "configured": s.configured,
                "healthy": s.healthy,
                "paused": bool(s.extras.get("paused")),
                "detail": s.detail,
            }
            for s in await registry.describe_all(refresh_health=True)
        ]
    except Exception:
        logger.exception("TTS provider snapshot failed")
        tts_providers = []
    if default_up is not None:
        return HealthStatus(
            tts_up=default_up,
            stt_up=stt_up_res,
            llm_up=llm_up_res,
            stt_fault=stt_fault,
            tts_providers=tts_providers,
        )
    return HealthStatus(
        tts_up=tts_up_res,
        stt_up=stt_up_res,
        llm_up=llm_up_res,
        tts_fault=tts_fault,
        stt_fault=stt_fault,
        tts_power=power.state,
        tts_power_error=power.last_error,
        tts_providers=tts_providers,
    )


@app.get("/v1/health")
async def get_health():
    health = await _get_health(None)
    return health


@app.get("/v1/tts/providers")
async def tts_providers(refresh: bool = True):
    """Snapshot every registered TTS provider's status.

    Drives the admin "provider health" panel and is the canonical "is voice
    going to work?" probe for ops dashboards. `refresh=true` (default) runs
    each provider's health probe before returning so the response reflects
    current reality. Set `refresh=false` for a cheap cached read.
    """
    registry = get_registry()
    statuses = await registry.describe_all(refresh_health=refresh)
    return {
        "default_provider": registry.default_provider_name,
        "providers": [s.model_dump() for s in statuses],
    }


@app.get("/v1/tts/moshi/test")
async def tts_moshi_test():
    """The Moshi server this install uses right now (re-read, uncached) and
    whether it accepts our key: the Integrations › Moshi server Test button."""
    return await check_moshi_server()


@app.get("/v1/tts/admin/capabilities")
def tts_admin_capabilities():
    mode, mode_source = _detect_tts_mode()
    return {
        "mode": mode,
        "mode_source": mode_source,
        "restart_supported": True,
        # The restart goes through llm-bawt's fenced handoff route, which
        # needs the backend's service token (TASK-1171).
        "restart_configured": tts_restart.restart_configured(),
        # TASK-1678: awake | sleeping | asleep | waking, idle window and age.
        "power": get_tts_power().status(),
    }


@app.post("/v1/tts/admin/restart")
async def restart_tts_service(force: bool = False):
    """Ask llm-bawt to restart the TTS service; returns the tracked operation.

    It ends as ``completed``, ``failed``, ``timeout`` (restarted but never
    healthy) or ``uncertain`` (no proof by the deadline; never retried).
    """
    global _tts_latest_restart_operation_id

    if not force:
        for operation in _tts_restart_operations.values():
            if operation.get("status") in {"queued", "running"}:
                raise HTTPException(
                    status_code=409,
                    detail={
                        "message": "A TTS restart is already in progress.",
                        "operation_id": operation.get("id"),
                    },
                )

    operation_id = uuid.uuid4().hex
    operation = TtsRestartOperation(
        id=operation_id,
        status="queued",
        created_at=_now_iso(),
        message="Restart requested",
    ).model_dump()
    _tts_restart_operations[operation_id] = operation
    _tts_latest_restart_operation_id = operation_id

    task = asyncio.create_task(_run_tts_restart(operation_id))
    _tts_restart_tasks[operation_id] = task
    task.add_done_callback(lambda _t: _tts_restart_tasks.pop(operation_id, None))
    return operation


@app.get("/v1/tts/admin/restart")
def latest_tts_restart_status():
    if _tts_latest_restart_operation_id is None:
        return {"operation": None}
    operation = _tts_restart_operations.get(_tts_latest_restart_operation_id)
    return {"operation": operation}


@app.get("/v1/tts/admin/restart/{operation_id}")
async def tts_restart_status(operation_id: str, wait: float = 0):
    """``wait`` > 0 holds the request until the restart ends (or ``wait`` s pass).

    TASK-2109: the page follows a restart with one held request instead of a
    2s poll; the response is the same operation either way.
    """
    operation = _tts_restart_operations.get(operation_id)
    if operation is None:
        raise HTTPException(status_code=404, detail="Unknown restart operation id")
    task = _tts_restart_tasks.get(operation_id)
    if wait > 0 and task is not None and not task.done():
        try:
            await asyncio.wait_for(
                asyncio.shield(task), timeout=min(wait, TTS_RESTART_MAX_WAIT_SEC)
            )
        except Exception:  # noqa: BLE001 - timeout, or a crash the op already records
            pass
    return operation


class TtsMixSource(BaseModel):
    voice: str = Field(min_length=1, max_length=512)
    weight: float = Field(gt=0, le=1)


class TtsPreviewRequest(BaseModel):
    voice: str = Field(min_length=1, max_length=512)
    text: str = Field(
        default="Hello! This is a preview of this voice. How does it sound?",
        min_length=1,
        max_length=4_000,
    )
    # Post-synthesis makeup gain. Defaults to unity so existing quick previews
    # are byte-for-byte equivalent in level; Speech Studio opts into a louder
    # default and bakes it into both playback and the downloaded WAV.
    output_gain: float = Field(default=1.0, ge=0.5, le=4.0)
    # TASK-176: optional Azure SSML overrides for "preview my tweak before
    # saving" flows. Ignored for non-Azure providers. None means "use the
    # voice's persisted config from admin state". Sending any of these
    # opts the preview into the buffered SSML synthesis path.
    style: str | None = None
    style_degree: float | None = None
    role: str | None = None
    rate: str | None = None
    pitch: str | None = None
    volume: str | None = None
    # TASK-3472: hear an unsaved Moshi mix. Source voice ids and weights;
    # `voice` should be one of them (it picks the Moshi provider).
    mix: list[TtsMixSource] | None = Field(default=None, min_length=2, max_length=3)
    # TASK-3838: hear a Moshi voice at this speed instead of its saved one.
    speed: float | None = Field(default=None, ge=MIN_SPEED, le=MAX_SPEED)


@app.post("/v1/tts/preview")
async def tts_preview(body: TtsPreviewRequest):
    """Synthesize a short audio clip for a given voice and return WAV bytes.

    Synthesis goes through `stream_utterance` — the same shared path as
    chat streaming voice — so every provider (Moshi, Azure, Grok, ...) uses
    its real protocol implementation instead of an inline copy. Voice-ID →
    engine-voice resolution (e.g. moshi path_on_server from the admin
    catalog) also lives there. Non-strict: a voice no catalog knows is tried
    on the default provider.
    """
    from bawthub.tts.base_provider import TTSAudioChunk

    registry = get_registry()
    try:
        template, _ = await select_voice_template(
            body.voice, registry=registry, strict=False
        )
    except VoiceUnavailableError as exc:
        raise HTTPException(status_code=503, detail=exc.detail) from exc

    logger.info("TTS preview via %s: voice=%r", template.provider_name, body.voice)

    # Build optional Azure overrides from the request (TASK-176). The
    # session's _resolve_overrides falls back to admin state when these
    # are None, so the existing persisted-config preview still works.
    session_kwargs: dict[str, object] = {}
    if template.provider_name == "azure" and (
        body.style
        or body.role
        or body.style_degree is not None
        or body.rate
        or body.pitch
        or body.volume
    ):
        try:
            voice_cfg = AzureVoiceConfig(
                style=body.style,
                style_degree=body.style_degree,
                role=body.role,
            )
            # Layer the prosody tweaks over stored settings so the operator
            # only specifies what they're previewing.
            tweaks = {
                "default_rate": body.rate,
                "default_pitch": body.pitch,
                "default_volume": body.volume,
            }
            provider_settings = (
                get_store()
                .get(AzureSettings)
                .model_copy(update={k: v for k, v in tweaks.items() if v})
            )
            session_kwargs["voice_config"] = voice_cfg
            session_kwargs["provider_settings"] = provider_settings
        except Exception:
            logger.exception(
                "Failed to assemble Azure preview overrides; "
                "falling back to persisted config"
            )

    if body.speed is not None and template.provider_name == "moshi":
        session_kwargs["speed"] = body.speed

    if body.mix:
        if template.provider_name != "moshi":
            raise HTTPException(
                status_code=400, detail="Only Moshi voices can be mixed"
            )
        from bawthub.tts import moshi_mix

        try:
            session_kwargs["voice_embedding"] = await asyncio.to_thread(
                moshi_mix.blend,
                [(template.resolve_voice(s.voice), s.weight) for s in body.mix],
            )
        except moshi_mix.MixError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc
        except Exception as exc:
            logger.exception("Voice mix failed")
            raise HTTPException(
                status_code=502, detail="Couldn't fetch the source voices"
            ) from exc

    all_pcm: list[np.ndarray] = []
    # Short previews remain snappy, while the admin Speech Studio can render a
    # longer passage without colliding with the historical fixed 30s timeout.
    # The ceiling still bounds stalled providers and keeps one request from
    # occupying a worker indefinitely.
    timeout_seconds = min(180.0, max(30.0, len(body.text) / 18.0 + 20.0))
    try:
        clock = asyncio.get_running_loop().time
        async with asyncio.timeout(STREAM_WAIT_S + timeout_seconds) as limit:
            async for msg in stream_utterance(
                body.voice,
                body.text,
                registry=registry,
                strict=False,
                session_kwargs=session_kwargs,
                # A preview is for hearing this exact voice: wake Moshi.
                allow_standin=False,
                on_open=lambda: limit.reschedule(clock() + timeout_seconds),
            ):
                if isinstance(msg, TTSAudioChunk):
                    all_pcm.append(np.array(msg.pcm, dtype=np.float32))
    except (TimeoutError, asyncio.TimeoutError) as exc:
        raise HTTPException(
            status_code=504,
            detail=(
                f"{template.provider_name} synthesis timed out after "
                f"{timeout_seconds:.0f} seconds"
            ),
        ) from exc
    except VoiceUnavailableError as exc:
        raise HTTPException(status_code=503, detail=exc.detail) from exc
    except Exception as exc:
        logger.exception("TTS preview synthesis failed")
        raise HTTPException(status_code=502, detail="TTS synthesis failed") from exc

    if not all_pcm:
        raise HTTPException(status_code=502, detail="TTS returned no audio")

    audio = np.concatenate(all_pcm, axis=0)
    if set(session_kwargs) - {"speed"}:
        audio = level_clip(audio, SAMPLE_RATE)  # unsaved changes: no level yet
    if body.output_gain <= 1.0:
        amplified_audio = audio * body.output_gain
    else:
        # Boost quiet material while rounding peaks into a soft limiter instead
        # of hard-clipping them. Dividing by tanh(gain) keeps full-scale input
        # at full scale and preserves the requested gain around quieter samples.
        amplified_audio = np.tanh(audio * body.output_gain) / np.tanh(body.output_gain)
    audio_int16 = np.clip(amplified_audio * 32767, -32768, 32767).astype(np.int16)
    buf = io.BytesIO()
    with wave.open(buf, "wb") as wf:
        wf.setnchannels(1)
        wf.setsampwidth(2)
        wf.setframerate(SAMPLE_RATE)
        wf.writeframes(audio_int16.tobytes())
    buf.seek(0)
    return StreamingResponse(
        buf,
        media_type="audio/wav",
        headers={"Content-Disposition": f'inline; filename="preview-{body.voice}.wav"'},
    )


@app.websocket("/v1/realtime")
async def websocket_route(websocket: WebSocket):
    global _last_profile, _current_profile
    if PROFILE_ACTIVE and _current_profile is None:
        from pyinstrument import Profiler

        logger.info("Profiler started.")
        _current_profile = Profiler(interval=0.0001, async_mode="disabled")
        import inspect

        frame = inspect.currentframe()
        while frame is not None and frame.f_back:
            frame = frame.f_back
        _current_profile.start(caller_frame=frame)

    page_id = voice_sessions.claim_page(
        websocket.query_params.get("page", ""),
        (websocket.headers.get(VOICE_USER_HEADER) or "").strip(),
    )
    # TASK-4199: a redial takes the place of this page's dropped connection.
    redial = voice_sessions.replace_page_calls(page_id)
    if SEMAPHORE.locked() and not redial:
        # Waiting in line would leave the caller talking to nobody.
        await websocket.accept(subprotocol="realtime")
        await _report_websocket_exception(websocket, MissingServiceAtCapacity("call"))
        return

    async with SEMAPHORE:
        try:
            task = asyncio.current_task()
            assert task is not None  # websocket_route runs in an asyncio task
            connection_id = voice_sessions.connect(
                task, page_id=page_id, place=place_of(websocket)
            )
        except AdmissionDenied:
            await websocket.close(
                code=status.WS_1013_TRY_AGAIN_LATER,
                reason="Voice is parked for GPU handoff",
            )
            return
        try:
            # The `subprotocol` argument is important because the client specifies what
            # protocol(s) it supports and OpenAI uses "realtime" as the value. If we
            # don't set this, the client will think this is not the right endpoint and
            # will not connect.
            await websocket.accept(subprotocol="realtime")

            handler = BawtHubHandler(page_id)
            voice_sessions.set_speaker(
                connection_id,
                handler.tell_delivered,
                handler.stop_sending,
                handler.switch,
            )
            async with handler:
                await handler.start_up()
                await _run_route(websocket, handler, connection_id)

        except Exception as exc:
            await _report_websocket_exception(websocket, exc)
        finally:
            voice_sessions.disconnect(connection_id)
            if _current_profile is not None:
                _current_profile.stop()
                logger.info("Profiler saved.")
                _last_profile = _current_profile
                _current_profile = None


_SERVICE_LABELS = {
    "stt": "Speech recognition",
    "stt-fallback": "Speech recognition",
    "tts": "The speech server",
    "llm": "The bots' server",
}


def _service_label(exc: MissingServiceAtCapacity | MissingServiceTimeout) -> str:
    return _SERVICE_LABELS.get(exc.service, exc.service)


async def _report_websocket_exception(websocket: WebSocket, exc: Exception):
    error_message = None
    tts_error_message = None
    # A page redials after 1011 but not after 1013: a full server is an answer.
    code = status.WS_1011_INTERNAL_ERROR

    for leaf in iter_leaf_exceptions(exc):
        if isinstance(leaf, MissingServiceUnavailable):
            error_message = (
                f"{_service_label(leaf)} can't be reached right now. "
                "Please try again later."
            )
        elif isinstance(leaf, MissingServiceAtCapacity):
            if leaf.service == "call":
                code = status.WS_1013_TRY_AGAIN_LATER
            error_message = (
                "Too many people are on calls right now. Please try again later."
                if leaf.service == "call"
                else f"{_service_label(leaf)} is busy right now. "
                "Please try again later."
            )
        elif isinstance(leaf, MissingServiceTimeout):
            error_message = (
                f"{_service_label(leaf)} took too long to answer. "
                "Please try again later."
            )
        elif isinstance(leaf, TTSProviderError):
            tts_error_message = str(leaf)
        elif isinstance(leaf, WebSocketClosedError):
            logger.debug("Websocket was closed.")
        else:
            logger.exception("Unexpected error: %r", leaf)
            error_message = "Internal server error"

    # A concurrent teardown failure must not erase the actionable speech
    # failure. Generic errors remain in server logs, not in the user message.
    error_message = tts_error_message or error_message
    if error_message is not None:
        try:
            await websocket.send_text(
                make_ora_error(type="fatal", message=error_message).model_dump_json()
            )
        except WebSocketDisconnect:
            logger.warning("Failed to send error message due to disconnect.")

        try:
            await websocket.close(
                code=code,
                reason=error_message.encode("utf-8")[:120].decode(
                    "utf-8", errors="ignore"
                ),
            )
        except RuntimeError:
            logger.warning("Socket already closed.")


async def _run_route(websocket: WebSocket, handler: BawtHubHandler, connection_id: str):
    health = await get_health()
    if not health.realtime_ready:
        logger.info("Health check failed, closing WebSocket connection.")
        raise MissingServiceUnavailable("llm" if health.stt_up else "stt")

    emit_queue: asyncio.Queue[ora.ServerEvent] = asyncio.Queue()
    # TASK-4003: the iPhone app's own call screen sends and plays raw PCM16.
    pcm16 = websocket.query_params.get("format") == "pcm16"
    # TASK-3317: the server can end the call (its bot was deleted).
    watcher = asyncio.create_task(
        _close_when_ended(websocket, connection_id), name="close_when_ended()"
    )
    bot_watcher = asyncio.create_task(
        voice_sessions.watch_bot(connection_id), name="watch_bot()"
    )
    try:
        async with asyncio.TaskGroup() as tg:
            receiving = tg.create_task(
                receive_loop(
                    websocket, handler, emit_queue, connection_id, pcm16=pcm16
                ),
                name="receive_loop()",
            )
            tg.create_task(
                emit_loop(websocket, handler, emit_queue, pcm16=pcm16),
                name="emit_loop()",
            )
            tg.create_task(handler.quest_manager.wait(), name="quest_manager.wait()")
            replaced = tg.create_task(
                _stop_when_replaced(connection_id), name="replaced()"
            )
            # The group waits for every task, and this one may never finish.
            receiving.add_done_callback(lambda _: replaced.cancel())
            if logger.isEnabledFor(logging.DEBUG):
                tg.create_task(debug_running_tasks(), name="debug_running_tasks()")
    finally:
        watcher.cancel()
        bot_watcher.cancel()
        logger.info("websocket_route() finished")


async def _stop_when_replaced(connection_id: str) -> NoReturn:
    """TASK-4199: end a connection whose page dialed again, without waiting
    for a close handshake with a peer that is gone."""
    await voice_sessions.wait_replaced(connection_id)
    logger.info("Call connection replaced by its page's redial")
    raise WebSocketClosedError()


async def _refuse(websocket: WebSocket, reason: str) -> NoReturn:
    """Close a call that may not continue and stop every loop serving it.

    Raising (not returning) ends the route's TaskGroup, so the emit loop and
    quests don't keep running on a refused call.
    """
    try:
        await websocket.close(code=status.WS_1008_POLICY_VIOLATION, reason=reason)
    except RuntimeError:
        logger.warning("Socket already closed.")
    raise WebSocketClosedError()


async def _close_when_ended(websocket: WebSocket, connection_id: str) -> None:
    """Close the socket with the server's reason once the call is ended.

    The page shows the close reason ("Voice call disconnected: <reason>"); the
    receive and emit loops then stop on the closed socket as on any hangup.
    """
    reason = await voice_sessions.wait_ended(connection_id)
    logger.info("Call ended by server: %s", reason)
    try:
        await websocket.close(
            code=status.WS_1000_NORMAL_CLOSURE,
            reason=reason.encode("utf-8")[:120].decode("utf-8", errors="ignore"),
        )
    except RuntimeError:
        logger.warning("Socket already closed.")


async def receive_loop(
    websocket: WebSocket,
    handler: BawtHubHandler,
    emit_queue: asyncio.Queue[ora.ServerEvent],
    connection_id: str,
    *,
    pcm16: bool = False,
):
    """Receive messages from the WebSocket.

    Can decide to send messages via `emit_queue`.
    """
    opus_input = None if pcm16 else OpusInput()
    while True:
        try:
            message_raw = await websocket.receive_text()
        except WebSocketDisconnect as e:
            logger.info(
                "receive_loop() stopped because WebSocket disconnected: "
                f"{e.code=} {e.reason=}"
            )
            raise WebSocketClosedError() from e
        except RuntimeError as e:
            # This is expected when the client disconnects
            if "WebSocket is not connected" not in str(e):
                raise  # re-raise unexpected errors

            logger.info("receive_loop() stopped because WebSocket disconnected.")
            raise WebSocketClosedError() from e

        try:
            message: ora.ClientEvent = ClientEventAdapter.validate_json(message_raw)
        except json.JSONDecodeError as e:
            await emit_queue.put(
                ora.Error(
                    error=ora.ErrorDetails(
                        type="invalid_request_error",
                        message=f"Invalid JSON: {e}",
                    )
                )
            )
            continue
        except ValidationError as e:
            await emit_queue.put(
                ora.Error(
                    error=ora.ErrorDetails(
                        type="invalid_request_error",
                        message="Invalid message",
                        details=json.loads(e.json()),
                    )
                )
            )
            continue

        # First session.update must identify a bot and user. Later partial
        # updates inherit that identity; re-check every attempted bot/user
        # switch before changing handler state or accepting audio/text.
        if isinstance(message, ora.SessionUpdate):
            # TASK-2373: the Hono proxy pins a signed-in non-admin caller to
            # their own user; any other user_id is refused, a missing one filled.
            pinned = (websocket.headers.get(VOICE_USER_HEADER) or "").strip()
            if pinned:
                if message.session.user_id and message.session.user_id != pinned:
                    await _refuse(websocket, "Voice session not admitted")
                if not voice_sessions.is_admitted(connection_id):
                    message.session.user_id = pinned
                handler.open_bots_only = True
            previous_bot = voice_sessions.bot_of(connection_id)
            if message.session.bot_id:
                message.session.bot_id = await voice_sessions.settled_bot(
                    message.session.bot_id
                )
            try:
                voice_sessions.admit(
                    connection_id,
                    message.session.bot_id,
                    message.session.user_id,
                    open_bots_only=bool(pinned),
                )
            except AdmissionDenied:
                await _refuse(websocket, "Voice session not admitted")
            # TASK-3317: refuse a bot that no longer exists. Checked after
            # admit registers it, so a deletion (or a bot turning private)
            # during the check is caught by its end-calls signal instead.
            admitted_bot = voice_sessions.bot_of(connection_id)
            if admitted_bot != previous_bot and admitted_bot is not None:
                profile = await call_bot_profile(admitted_bot)
                if profile is None or (pinned and is_private(profile)):
                    await _refuse(websocket, BOT_GONE_REASON)
                # TASK-4564: a page or phone may still call a renamed bot by its old ID.
                current = profile.get("slug")
                if isinstance(current, str) and current and current != admitted_bot:
                    current = await voice_sessions.settled_bot(current)
                    voice_sessions.admit(
                        connection_id,
                        current,
                        message.session.user_id,
                        open_bots_only=bool(pinned),
                    )
                    message.session.bot_id = admitted_bot = current
                handler.agent_bot = bool(profile.get("agent_backend"))
                handler.usual_speaker = usual_speaker(profile)
                call_follow.follow_call(
                    message.session.user_id or handler.user_id or "", admitted_bot
                )
        elif not voice_sessions.is_admitted(connection_id):
            await _refuse(websocket, "Voice session not configured")

        if isinstance(message, ora.InputAudioBufferAppend):
            data = base64.b64decode(message.audio)
            pcm = (
                pcm16_to_float32(data)
                if opus_input is None
                else await opus_input.decode(data)
            )
            if pcm is None:
                continue

            if pcm.size:
                await handler.receive((SAMPLE_RATE, pcm[np.newaxis, :]))
        elif isinstance(message, ora.SessionUpdate):
            await handler.update_session(message.session)
            await handler.sync_front()
            await emit_queue.put(
                ora.SessionUpdated(
                    session=message.session, audio_format="pcm16" if pcm16 else "opus"
                )
            )
            if handler.tts_mode and (
                "voice" in message.session.model_fields_set
                or message.session.tts_mode is True
            ):
                await handler.prepare_voice()
        elif isinstance(message, ora.BawtHubTextPrompt):
            await handler.receive_text_prompt(
                message.text, message.attachments, message.prompt_id
            )

        elif isinstance(message, ora.BawtHubAttachment):
            handler.attachments.update(message)

        elif isinstance(message, ora.BawtHubForceResponse):
            await handler.force_response()

        elif isinstance(message, ora.BawtHubCancelPending):
            await handler.review.cancel_pending()

        elif isinstance(message, ora.BawtHubStartOver):
            await handler.start_over()

        elif isinstance(message, ora.BawtHubInterrupt):
            await handler.stop_talking()

        elif isinstance(message, ora.BawtHubCallSwitchReady):
            handler.switch.page_ready(message)

        elif isinstance(message, ora.BawtHubCallSwitchRequest):
            handler.switch.pick(message.bot_id)

        else:
            logger.info("Ignoring message: %s", str(message)[:100])


class EmitDebugLogger:
    def __init__(self):
        self.last_emitted_n = 0
        self.last_emitted_type = ""

    def on_emit(self, to_emit: ora.ServerEvent):
        if self.last_emitted_type == to_emit.type:
            self.last_emitted_n += 1
        else:
            self.last_emitted_n = 1
            self.last_emitted_type = to_emit.type

        if self.last_emitted_n == 1:
            logger.debug(f"Emitting: {to_emit.type}")
        else:
            logger.debug(f"Emitting ({self.last_emitted_n}): {self.last_emitted_type}")


async def emit_loop(
    websocket: WebSocket,
    handler: BawtHubHandler,
    emit_queue: asyncio.Queue[ora.ServerEvent],
    *,
    pcm16: bool = False,
):
    """Send messages to the WebSocket."""
    emit_debug_logger = EmitDebugLogger()

    opus_writer = OpusOutput()
    # TASK-3870: reply audio sent so far; places each word on that stream.
    audio_sent_s = 0.0

    while True:
        if (
            websocket.application_state == WebSocketState.DISCONNECTED
            or websocket.client_state == WebSocketState.DISCONNECTED
        ):
            logger.info("emit_loop() stopped because WebSocket disconnected")
            raise WebSocketClosedError()

        try:
            to_emit = emit_queue.get_nowait()
        except asyncio.QueueEmpty:
            emitted_by_handler = await handler.emit()

            if emitted_by_handler is None:
                continue
            elif isinstance(emitted_by_handler, ora.ServerEvent):
                to_emit = emitted_by_handler
                if isinstance(to_emit, ora.ResponseTextDelta):
                    places = to_emit.model_dump(include={"at", "end"})
                    to_emit = to_emit.model_copy(
                        update={
                            key: max(0.0, audio_sent_s + place)
                            for key, place in places.items()
                            if place is not None
                        }
                    )
            else:
                _sr, audio = emitted_by_handler
                audio = audio_to_float32(audio)
                audio_sent_s += audio.shape[-1] / SAMPLE_RATE
                encoded = (
                    float32_to_pcm16(audio)
                    if pcm16
                    else await asyncio.to_thread(opus_writer.append_pcm, audio)
                )
                # Due to buffering/chunking, Opus doesn't necessarily output something on every PCM added
                if encoded:
                    to_emit = ora.ResponseAudioDelta(
                        delta=base64.b64encode(encoded).decode("utf-8"),
                    )
                else:
                    continue

        emit_debug_logger.on_emit(to_emit)

        try:
            await websocket.send_text(to_emit.model_dump_json())
        except (WebSocketDisconnect, RuntimeError) as e:
            if isinstance(e, RuntimeError):
                if "Unexpected ASGI message 'websocket.send'" in str(e):
                    # This is expected when the client disconnects
                    message = f"emit_loop() stopped because WebSocket disconnected: {e}"
                else:
                    raise
            else:
                message = (
                    "emit_loop() stopped because WebSocket disconnected: "
                    f"{e.code=} {e.reason=}"
                )

            logger.info(message)
            raise WebSocketClosedError() from e


def _cors_headers_for_error(request: Request):
    origin = request.headers.get("origin")
    allow_origin = origin if origin in CORS_ALLOW_ORIGINS else None
    headers = {"Access-Control-Allow-Credentials": "true"}
    if allow_origin:
        headers["Access-Control-Allow-Origin"] = allow_origin

    return headers


@app.exception_handler(HTTPException)
async def http_exception_handler(request: Request, exc: HTTPException):
    # We need this so that CORS header are added even when the route raises an
    # exception. Otherwise you get a confusing CORS error even if the issue is totally
    # unrelated.
    return JSONResponse(
        status_code=exc.status_code,
        content={"detail": exc.detail},
        headers=_cors_headers_for_error(request),
    )


@app.exception_handler(Exception)
async def general_exception_handler(request: Request, exc: Exception):
    # We need this so that CORS header are added even when the route raises an
    # exception. Otherwise you get a confusing CORS error even if the issue is totally
    # unrelated.
    return JSONResponse(
        status_code=500,
        content={"detail": "Internal server error"},
        headers=_cors_headers_for_error(request),
    )


if __name__ == "__main__":
    import sys

    print(f"Run this via:\nfastapi dev {sys.argv[0]}")
    exit(1)
