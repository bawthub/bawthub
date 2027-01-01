"""Whisper GPU STT worker with model-ready health, no database."""

import asyncio
import logging
import os
import re
import subprocess
import time
from collections.abc import Callable
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Any

import msgpack
import numpy as np
from fastapi import FastAPI, Request, WebSocket, WebSocketDisconnect
from fastapi.responses import JSONResponse

from whisper_stt_service.download_model import ModelFetchError, ensure_model
from whisper_stt_service.runtime import (
    MAX_FINAL_SAMPLES,
    MAX_PROMPT_CHARS,
    MODEL_NAME,
    MODEL_REVISION,
    WhisperRuntime,
    resample_to_model_rate,
)

logger = logging.getLogger(__name__)

GPU_RETRY_SEC = 30.0
GPU_LOST_CHECK_SEC = 30.0
# How long a clip waits for the one being read (TASK-5085). Callers give up
# within 2 s and a read takes about 0.2 s; past this, they keep their live words.
BUSY_WAIT_SEC = 0.5


async def run_blocking[T](function: Callable[..., T], *args: Any) -> T:
    """Do not end a session while cancelled native inference still runs."""
    task = asyncio.create_task(asyncio.to_thread(function, *args))
    try:
        return await asyncio.shield(task)
    except asyncio.CancelledError:
        await task
        raise


def gpu_free_mib() -> int | None:
    """Free memory on the first GPU, or None when nvidia-smi can't say."""
    try:
        out = subprocess.run(
            ["nvidia-smi", "--query-gpu=memory.free", "--format=csv,noheader,nounits"],
            capture_output=True,
            text=True,
            timeout=10,
        ).stdout
        return int(out.split()[0])
    except (OSError, subprocess.SubprocessError, ValueError, IndexError):
        return None


# What nvidia-smi says once a card has dropped off the bus (TASK-4894). Only
# these words count: a missing nvidia-smi or a driver mismatch is not a lost card.
GPU_LOST = re.compile(
    r"unable to determine the device handle|gpu is lost|no devices (were )?found",
    re.IGNORECASE,
)


def gpu_lost() -> bool:
    try:
        out = subprocess.run(
            ["nvidia-smi", "-L"], capture_output=True, text=True, timeout=2
        )
    except (OSError, subprocess.SubprocessError):
        return False
    return bool(GPU_LOST.search(out.stdout + out.stderr))


async def wait_for_gpu_memory(
    device: str,
    free_mib: Callable[[], int | None] = gpu_free_mib,
    retry_sec: float = GPU_RETRY_SEC,
) -> None:
    """TASK-3252: never load beside other GPU voice models that need the room.

    With ``WHISPER_MIN_FREE_GPU_MIB`` set, the model loads only once that much
    GPU memory is free, so it can't push live speech or TTS out of memory.
    Until then the service doesn't answer and callers keep their live words.
    """
    need = int(os.environ.get("WHISPER_MIN_FREE_GPU_MIB", "0") or 0)
    warned = False
    while need and device == "cuda":
        free = await asyncio.to_thread(free_mib)
        if free is None or free >= need:
            return
        if not warned:
            logger.warning(
                "Waiting for GPU memory before loading Whisper: %d MiB free, needs %d",
                free,
                need,
            )
            warned = True
        await asyncio.sleep(retry_sec)


def create_app(
    runtime: WhisperRuntime | None = None,
    max_sessions: int | None = None,
    card_lost: Callable[[], bool] = gpu_lost,
    busy_wait_sec: float = BUSY_WAIT_SEC,
) -> FastAPI:
    fetch = runtime is None
    runtime = runtime or WhisperRuntime(
        Path(os.environ.get("WHISPER_MODEL_PATH", "/models/whisper/" + MODEL_NAME)),
        device=os.environ.get("WHISPER_DEVICE", "cuda"),
    )
    limit = max_sessions or int(os.environ.get("WHISPER_MAX_SESSIONS", "4"))
    active = 0
    transcribing = asyncio.Lock()
    lost, lost_read_at = False, float("-inf")

    @asynccontextmanager
    async def lifespan(app: FastAPI):
        try:
            if fetch:
                # First start downloads the pinned, SHA-256-checked model.
                await run_blocking(ensure_model, runtime.model_path)
            await wait_for_gpu_memory(runtime.device)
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
        nonlocal lost, lost_read_at
        # A loaded model outlives its card, so ask the driver now and then.
        if (
            runtime.device == "cuda"
            and time.monotonic() - lost_read_at > GPU_LOST_CHECK_SEC
        ):
            lost_read_at = time.monotonic()
            lost = await asyncio.to_thread(card_lost)
        error = runtime.error or ("The graphics card is gone" if lost else None)
        ready = runtime.model is not None and error is None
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
                "error": error,
            },
            status_code=200 if ready else 503,
        )

    @app.post("/api/transcribe")
    async def transcribe(request: Request):
        """TASK-3252: one finished utterance in, words with times out.

        Body: MessagePack map ``{"audio": <float32 LE 24 kHz mono bytes>,
        "prompt": <str>}``. Reply: ``{"words": [{"text", "start", "end"}]}``
        with times in seconds from the start of the clip.
        """
        if runtime.model is None or runtime.error:
            return JSONResponse({"error": "Whisper STT unavailable"}, status_code=503)
        try:
            await asyncio.wait_for(transcribing.acquire(), busy_wait_sec)
        except TimeoutError:
            return JSONResponse({"error": "Whisper STT busy"}, status_code=503)
        try:
            return await _transcribe(request)
        finally:
            transcribing.release()

    async def _transcribe(request: Request) -> JSONResponse:
        limit_bytes = MAX_FINAL_SAMPLES * 4 + 64 * 1024
        try:
            declared = int(request.headers.get("content-length") or 0)
        except ValueError:
            declared = 0
        if declared > limit_bytes:
            return JSONResponse({"error": "Audio too long"}, status_code=413)
        chunks: list[bytes] = []
        size = 0
        async for chunk in request.stream():
            size += len(chunk)
            if size > limit_bytes:
                return JSONResponse({"error": "Audio too long"}, status_code=413)
            chunks.append(chunk)
        body = b"".join(chunks)
        try:
            message = msgpack.unpackb(body, raw=False)
            raw = message["audio"]
            prompt = message.get("prompt") or ""
            if not isinstance(raw, bytes) or not isinstance(prompt, str):
                raise ValueError
            audio = np.frombuffer(raw, dtype="<f4")
            if not 0 < audio.size <= MAX_FINAL_SAMPLES or not np.isfinite(audio).all():
                raise ValueError
        except Exception:  # noqa: BLE001 - any malformed body is a 400
            return JSONResponse({"error": "Expected audio and prompt"}, status_code=400)
        prompt = " ".join(prompt.split())[-MAX_PROMPT_CHARS:]
        words = await run_blocking(
            runtime.transcribe_words, resample_to_model_rate(audio), prompt or None
        )
        return JSONResponse({"words": words})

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
