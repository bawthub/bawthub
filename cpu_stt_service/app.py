"""Single-slot CPU STT worker with model-ready health, no GPU or database."""

import asyncio
import logging
import os
from collections.abc import Callable
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Any

import msgpack
import numpy as np
from fastapi import FastAPI, Request, WebSocket, WebSocketDisconnect
from fastapi.responses import JSONResponse

from cpu_stt_service import final_pass
from cpu_stt_service.download_model import ModelFetchError, ensure_model
from cpu_stt_service.runtime import MODEL_NAME, MODEL_SHA256, CpuRuntime

logger = logging.getLogger(__name__)

# How long a clip waits for the one being read (TASK-5085). Longer than on a GPU:
# a read takes up to about 1.5 s here, and callers give up after 4 s.
BUSY_WAIT_SEC = 2.0


async def run_cpu[T](function: Callable[..., T], *args: Any) -> T:
    """Do not release the slot while cancelled native inference still runs."""
    task = asyncio.create_task(asyncio.to_thread(function, *args))
    try:
        return await asyncio.shield(task)
    except asyncio.CancelledError:
        await task
        raise


def create_app(
    runtime: CpuRuntime | None = None,
    reader: final_pass.FinalReader | None = None,
    busy_wait_sec: float = BUSY_WAIT_SEC,
) -> FastAPI:
    fetch = runtime is None
    runtime = runtime or CpuRuntime(
        Path(os.environ.get("CPU_STT_MODEL_PATH", "/models/vosk/" + MODEL_NAME))
    )
    # TASK-3527: the Whisper re-read is optional (CPU_STT_FINAL_PASS=0 skips
    # it); without it the live Vosk words stand.
    if reader is None and fetch and os.environ.get("CPU_STT_FINAL_PASS", "1") != "0":
        reader = final_pass.FinalReader(
            Path("/models/whisper"),
            threads=int(os.environ.get("CPU_STT_FINAL_THREADS", "4")),
        )
    slot = asyncio.Lock()
    rereading = asyncio.Lock()

    async def load_reader() -> None:
        assert reader is not None
        try:
            await run_cpu(reader.load, final_pass.BASE)
            window = await run_cpu(reader.window_sec)
        except Exception as exc:  # noqa: BLE001 - live words keep working
            reader.error = f"Whisper re-read unavailable: {exc}"
            logger.error(reader.error)
            return
        # TASK-4502: the caller waits for the re-read, so a slow CPU keeps base.en.
        fast = window <= final_pass.SMALL_MAX_WINDOW_SEC
        if fast:
            try:
                await run_cpu(reader.load, final_pass.SMALL)
            except Exception as exc:  # noqa: BLE001 - base.en keeps working
                logger.error("Whisper small.en unavailable: %s", exc)
        logger.info(
            "Whisper re-read ready (%s): a window took base.en %.2fs, %s for small.en",
            reader.model_name,
            window,
            "fast enough" if fast else "too slow",
        )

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
        # The Vosk model gates health; the re-read models load behind it.
        loading = asyncio.create_task(load_reader()) if fetch and reader else None
        yield
        if loading:
            loading.cancel()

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
                "final_pass_ready": bool(reader and reader.model and not reader.error),
                "final_pass_model": reader.model_name if reader else None,
            },
            status_code=200 if ready else 503,
        )

    @app.post("/api/transcribe")
    async def transcribe(request: Request):
        """One finished utterance in, words with times out (same contract as
        the GPU Whisper service): MessagePack ``{"audio": <float32 LE 24 kHz
        mono>, "prompt": <str>}`` -> ``{"words": [{"text", "start", "end"}]}``.
        """
        if reader is None or reader.model is None or reader.error:
            return JSONResponse(
                {"error": "Whisper re-read unavailable"}, status_code=503
            )
        try:
            await asyncio.wait_for(rereading.acquire(), busy_wait_sec)
        except TimeoutError:
            return JSONResponse({"error": "Whisper re-read busy"}, status_code=503)
        limit_bytes = final_pass.MAX_FINAL_SAMPLES * 4 + 64 * 1024
        try:
            body = b""
            async for chunk in request.stream():
                body += chunk
                if len(body) > limit_bytes:
                    return JSONResponse({"error": "Audio too long"}, status_code=413)
            try:
                message = msgpack.unpackb(body, raw=False)
                raw = message["audio"]
                prompt = message.get("prompt") or ""
                if not isinstance(raw, bytes) or not isinstance(prompt, str):
                    raise ValueError
                audio = np.frombuffer(raw, dtype="<f4")
                if (
                    not 0 < audio.size <= final_pass.MAX_FINAL_SAMPLES
                    or not np.isfinite(audio).all()
                ):
                    raise ValueError
            except Exception:  # noqa: BLE001 - any malformed body is a 400
                return JSONResponse(
                    {"error": "Expected audio and prompt"}, status_code=400
                )
            prompt = " ".join(prompt.split())[-final_pass.MAX_PROMPT_CHARS :]
            words = await run_cpu(
                reader.transcribe_words,
                final_pass.resample_to_model_rate(audio),
                prompt or None,
            )
            return JSONResponse({"words": words})
        finally:
            rereading.release()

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
