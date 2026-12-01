"""Whisper GPU STT worker with model-ready health, no database."""

import asyncio
import logging
import os
from collections.abc import Callable
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Any

import msgpack
from fastapi import FastAPI, WebSocket, WebSocketDisconnect
from fastapi.responses import JSONResponse

from whisper_stt_service.download_model import ModelFetchError, ensure_model
from whisper_stt_service.runtime import MODEL_NAME, MODEL_REVISION, WhisperRuntime

logger = logging.getLogger(__name__)


async def run_blocking[T](function: Callable[..., T], *args: Any) -> T:
    """Do not end a session while cancelled native inference still runs."""
    task = asyncio.create_task(asyncio.to_thread(function, *args))
    try:
        return await asyncio.shield(task)
    except asyncio.CancelledError:
        await task
        raise


def create_app(
    runtime: WhisperRuntime | None = None, max_sessions: int | None = None
) -> FastAPI:
    fetch = runtime is None
    runtime = runtime or WhisperRuntime(
        Path(os.environ.get("WHISPER_MODEL_PATH", "/models/whisper/" + MODEL_NAME)),
        device=os.environ.get("WHISPER_DEVICE", "cuda"),
    )
    limit = max_sessions or int(os.environ.get("WHISPER_MAX_SESSIONS", "4"))
    active = 0

    @asynccontextmanager
    async def lifespan(app: FastAPI):
        try:
            if fetch:
                # First start downloads the pinned, SHA-256-checked model.
                await run_blocking(ensure_model, runtime.model_path)
            await run_blocking(runtime.start)
        except ModelFetchError as exc:
            runtime.error = str(exc)
            logger.error(runtime.error)
        except Exception:
            runtime.error = "Whisper model failed to load"
            logger.exception(runtime.error)
        yield

    app = FastAPI(lifespan=lifespan)

    @app.get("/health")
    @app.get("/api/build_info")
    async def health():
        ready = runtime.model is not None and runtime.error is None
        return JSONResponse(
            {
                "model_ready": ready,
                "provider": "whisper",
                "device": runtime.device,
                "language": "en",
                "model": MODEL_NAME,
                "model_revision": MODEL_REVISION,
                "sessions": active,
                "max_sessions": limit,
                "error": runtime.error,
            },
            status_code=200 if ready else 503,
        )

    @app.websocket("/api/asr-streaming")
    async def recognize(websocket: WebSocket):
        nonlocal active
        await websocket.accept()

        async def send(message: dict):
            await websocket.send_bytes(msgpack.packb(message, use_bin_type=True))

        # Check and take a session slot on this event loop, with no await between.
        if runtime.model is None or runtime.error or active >= limit:
            await send({"type": "Error", "message": "Whisper STT unavailable or busy"})
            await websocket.close(code=1013)
            return
        active += 1
        try:
            session = runtime.session()
            await send({"type": "Ready"})
            while True:
                payload = await websocket.receive_bytes()
                if len(payload) > 256 * 1024:
                    raise ValueError("Speech frame too large")
                message = msgpack.unpackb(payload, raw=False)
                if not isinstance(message, dict):
                    raise ValueError("Speech frame must be a map")
                for response in await run_blocking(session.process, message):
                    await send(response)
        except WebSocketDisconnect:
            pass
        except Exception:
            logger.exception("Whisper speech stream failed")
            await send({"type": "Error", "message": "Whisper speech stream failed"})
            await websocket.close(code=1011)
        finally:
            active -= 1

    return app


app = create_app()
