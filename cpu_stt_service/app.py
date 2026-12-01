"""Single-slot CPU STT worker with model-ready health, no GPU or database."""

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

from cpu_stt_service.download_model import ModelFetchError, ensure_model
from cpu_stt_service.runtime import MODEL_NAME, MODEL_SHA256, CpuRuntime

logger = logging.getLogger(__name__)


async def run_cpu[T](function: Callable[..., T], *args: Any) -> T:
    """Do not release the slot while cancelled native inference still runs."""
    task = asyncio.create_task(asyncio.to_thread(function, *args))
    try:
        return await asyncio.shield(task)
    except asyncio.CancelledError:
        await task
        raise


def create_app(runtime: CpuRuntime | None = None) -> FastAPI:
    fetch = runtime is None
    runtime = runtime or CpuRuntime(
        Path(os.environ.get("CPU_STT_MODEL_PATH", "/models/vosk/" + MODEL_NAME))
    )
    slot = asyncio.Lock()

    @asynccontextmanager
    async def lifespan(app: FastAPI):
        try:
            if fetch:
                # First start downloads the pinned, checksum-verified model.
                await run_cpu(ensure_model, runtime.model_path)
            await run_cpu(runtime.start)
        except ModelFetchError as exc:
            runtime.error = str(exc)
            logger.error(runtime.error)
        except Exception:
            runtime.error = "CPU speech model failed to load"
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
                "provider": "vosk",
                "device": "cpu",
                "language": "en-US",
                "model": MODEL_NAME,
                "model_sha256": MODEL_SHA256,
                "error": runtime.error,
            },
            status_code=200 if ready else 503,
        )

    @app.websocket("/api/asr-streaming")
    async def recognize(websocket: WebSocket):
        await websocket.accept()

        async def send(message: dict):
            await websocket.send_bytes(msgpack.packb(message, use_bin_type=True))

        # Check and take the slot on this event loop, with no await between.
        if runtime.model is None or runtime.error or slot.locked():
            await send({"type": "Error", "message": "CPU STT unavailable or busy"})
            await websocket.close(code=1013)
            return
        async with slot:
            try:
                session = await run_cpu(runtime.session)
                await send({"type": "Ready"})
                while True:
                    payload = await websocket.receive_bytes()
                    if len(payload) > 256 * 1024:
                        raise ValueError("Speech frame too large")
                    message = msgpack.unpackb(payload, raw=False)
                    if not isinstance(message, dict):
                        raise ValueError("Speech frame must be a map")
                    for response in await run_cpu(session.process, message):
                        await send(response)
            except WebSocketDisconnect:
                pass
            except Exception:
                logger.exception("CPU speech stream failed")
                await send({"type": "Error", "message": "CPU speech stream failed"})
                await websocket.close(code=1011)

    return app


app = create_app()
