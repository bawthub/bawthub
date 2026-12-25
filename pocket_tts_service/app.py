"""LAN-internal HTTP transport: complete text in, incremental float32 PCM out."""

import asyncio
import os
import queue
import threading
import time
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Annotated, Callable, Protocol

from fastapi import FastAPI, File, Form, HTTPException, Request, UploadFile
from fastapi.responses import StreamingResponse
from pydantic import BaseModel, Field

from . import cloning_token
from .runtime import (
    MAX_REFERENCE_BYTES,
    InvalidReference,
    PocketRuntime,
    PocketUnavailable,
    configure_environment,
)


class SynthesisRequest(BaseModel):
    voice_id: str
    text: str = Field(min_length=1, max_length=1200)


class AudioWorker:
    """Owns the generator until it exits, including after HTTP cancellation.

    Only the worker thread releases the model slot; a disconnected client cannot
    admit a second model call while Pocket's own generation thread still runs.
    """

    def __init__(
        self,
        runtime: PocketRuntime,
        voice_id: str,
        text: str,
        state: object | None = None,
    ):
        self.runtime = runtime
        self.voice_id = voice_id
        self.text = text
        # A preview supplies its own in-memory state instead of a registered voice.
        self.state = state
        self.stop = threading.Event()
        self.done = threading.Event()
        self.chunks: queue.Queue[bytes] = queue.Queue(maxsize=2)
        self.error: Exception | None = None
        self.thread = threading.Thread(target=self._run, daemon=True)

    def start(self):
        self.thread.start()

    def _run(self):
        import numpy as np

        iterator = None
        try:
            iterator = (
                self.runtime.synthesize(self.voice_id, self.text, self.stop)
                if self.state is None
                else self.runtime.synthesize_state(self.state, self.text, self.stop)
            )
            for chunk in iterator:
                if self.stop.is_set():
                    # Keep pulling until Pocket joins its decoder thread. Closing
                    # a partially consumed generator abandons its internal threads.
                    continue
                samples = chunk.detach().cpu().numpy()
                if (
                    samples.ndim != 1
                    or not samples.size
                    or not np.isfinite(samples).all()
                ):
                    raise RuntimeError("Pocket emitted invalid audio")
                payload = samples.astype("<f4", copy=False).tobytes()
                # Bounded queue; if the consumer has gone away, stop rather than
                # permitting unbounded audio accumulation or a stuck model slot.
                blocked_at = time.monotonic()
                while not self.stop.is_set():
                    try:
                        self.chunks.put(payload, timeout=0.2)
                        break
                    except queue.Full:
                        if time.monotonic() - blocked_at > 5:
                            self.error = RuntimeError("Pocket audio consumer stalled")
                            self.stop.set()
                            break
        except Exception as exc:
            self.error = exc
            self.stop.set()
            if iterator is not None:
                try:
                    for _ in iterator:
                        pass  # Drain until Pocket's decoder joins; discard stale audio.
                except Exception:
                    pass
        finally:
            self.stop.set()
            if iterator is not None:
                iterator.close()
            self.runtime.slot.release()
            self.done.set()


class DisconnectProbe(Protocol):
    async def is_disconnected(self) -> bool: ...


async def stream_audio(worker: AudioWorker, request: DisconnectProbe):
    try:
        while True:
            if await request.is_disconnected():
                return
            try:
                chunk = await asyncio.to_thread(worker.chunks.get, True, 0.1)
            except queue.Empty:
                if worker.done.is_set():
                    # The worker may enqueue its final chunk between our timed-out
                    # get and the done check; flush it before ending the stream.
                    while True:
                        try:
                            yield worker.chunks.get_nowait()
                        except queue.Empty:
                            break
                    if worker.error:
                        # Once headers have gone out, transport failure terminates the
                        # stream; the provider must reject truncated/odd-length audio.
                        raise worker.error from None
                    return
                continue
            yield chunk
    finally:
        worker.stop.set()


def _release_if_unused(runtime: PocketRuntime):
    def release(task: asyncio.Task):
        if not task.cancelled() and task.exception() is None:
            runtime.slot.release()

    return release


def start_stream(
    worker: AudioWorker, request: Request, headers: dict[str, str]
) -> StreamingResponse:
    """Start a worker that already owns the model slot and stream its PCM."""
    try:
        worker.start()
    except BaseException:
        worker.runtime.slot.release()
        raise
    return StreamingResponse(
        stream_audio(worker, request),
        media_type="application/octet-stream",
        headers={
            "X-Audio-Sample-Rate": "24000",
            "X-Audio-Channels": "1",
            "X-Audio-Format": "pcm_f32le",
            "X-Pocket-Model-Revision": worker.runtime.model_revision,
            "Cache-Control": "no-store",
            **headers,
        },
    )


class Box:
    """One runtime per process; a mode change restarts the worker (TASK-2664).

    The token file is the single source of the desired mode: saving or removing
    it under ``mutate`` and then restarting means the newest write always wins,
    and Torch/Hub process-global state is only ever initialized once.
    """

    def __init__(
        self,
        runtime: PocketRuntime,
        factory: Callable[[str], PocketRuntime],
        token_file: Path | None,
        auto: bool,
        restart: Callable[[], None],
    ):
        self.runtime = runtime
        self.factory = factory
        self.token_file = token_file
        self.auto = auto
        self.restart = restart
        self.mutate = asyncio.Lock()
        self.loading: str | None = None  # mode being loaded at startup
        self.fallback_error: str | None = None
        self.total_bytes: int | None = None
        self.restarting = False

    def status(self) -> dict:
        rt = self.runtime
        cloning = rt.model is not None and rt.error is None and rt.mode == "cloning"
        return {
            "mode": rt.mode,
            "token_present": bool(
                self.token_file and cloning_token.present(self.token_file)
            ),
            "cloning_available": cloning and "alba" in rt.states,
            "alba_ready": rt.error is None and "alba" in rt.states,
            "loading": self.loading,
            "restarting": self.restarting,
            "downloaded_bytes": cloning_token.download_progress(rt.cache_dir)
            if self.loading == "cloning"
            else None,
            "total_bytes": self.total_bytes if self.loading == "cloning" else None,
            "error": self.fallback_error or rt.error,
        }

    def load(self) -> None:
        """Load this process's runtime; auto mode falls back to preset on failure."""
        rt = self.runtime
        self.loading = rt.mode
        if rt.mode == "cloning" and self.token_file:
            self.total_bytes = cloning_token.checkpoint_size(self.token_file)
        try:
            rt.start()
        except Exception as exc:
            # The exception type only: HF errors can carry URLs and headers.
            rt.error = type(exc).__name__
            if rt.mode == "cloning" and self.auto:
                # A revoked token or unreachable gated repo must not leave the
                # tenant silent: speak the preset voice and keep the reason.
                self.fallback_error = rt.error
                fallback = self.factory("preset")
                try:
                    fallback.start()
                except Exception as again:
                    fallback.error = type(again).__name__
                self.runtime = fallback
        finally:
            self.loading = None

    def request_restart(self) -> None:
        self.restarting = True
        self.restart()


def resolve_mode(mode: str, token_file: Path | None) -> str:
    if mode != "auto":
        return mode
    return "cloning" if token_file and cloning_token.present(token_file) else "preset"


def _exit_soon() -> None:
    # After the response is flushed; the container restart policy brings the
    # worker back in the mode the token file now selects.
    threading.Timer(0.5, os._exit, (0,)).start()


async def read_token(request: Request) -> str | None:
    """The submitted token, or None. Never raises a validation error that could
    echo the input back (FastAPI's default 422 body includes it)."""
    try:
        body = await request.json()
    except Exception:
        return None
    token = body.get("token") if isinstance(body, dict) else None
    return token if isinstance(token, str) else None


def create_app(
    runtime: PocketRuntime | None = None,
    factory: Callable[[str], PocketRuntime] | None = None,
    restart: Callable[[], None] = _exit_soon,
) -> FastAPI:
    token_env = os.environ.get("POCKET_HF_TOKEN_FILE")
    token_file = Path(token_env) if token_env else None
    mode_env = os.environ.get("POCKET_MODEL_MODE", "cloning")
    if factory is None:

        def default_factory(mode: str) -> PocketRuntime:
            return PocketRuntime(
                Path(os.environ.get("POCKET_CACHE_DIR", "/var/cache/pocket-tts")),
                Path(os.environ.get("POCKET_VOICES_DIR", "/var/lib/pocket-tts/voices")),
                mode=mode,
                token_file=token_file,
            )

        factory = default_factory
    if runtime is None:
        # First thing in the process: before the token check, the checkpoint
        # size lookup or the model load can import huggingface_hub.
        configure_environment(
            Path(os.environ.get("POCKET_CACHE_DIR", "/var/cache/pocket-tts")),
            token_file,
        )

    box = Box(
        runtime or factory(resolve_mode(mode_env, token_file)),
        factory,
        token_file,
        auto=mode_env == "auto",
        restart=restart,
    )

    @asynccontextmanager
    async def lifespan(_app: FastAPI):
        if box.runtime.model is not None:
            box.load()  # injected model: nothing to download
        else:
            # Serve status (and download progress) while the model loads.
            threading.Thread(target=box.load, daemon=True).start()
        yield

    app = FastAPI(title="Pocket TTS inference", lifespan=lifespan)

    @app.get("/v1/cloning")
    def cloning_status():
        return box.status()

    @app.post("/v1/token")
    async def save_token(request: Request):
        if box.token_file is None:
            raise HTTPException(503, "Token storage is not configured")
        token = await read_token(request)
        if token is None:
            return {"ok": False, "reason": cloning_token.INVALID}
        reason = await asyncio.to_thread(cloning_token.check, token)
        if reason:
            # The previous token, if any, stays in place.
            return {"ok": False, "reason": reason}
        async with box.mutate:
            await asyncio.to_thread(cloning_token.store, box.token_file, token)
            box.request_restart()
        return {"ok": True}

    @app.delete("/v1/token")
    async def delete_token():
        if box.token_file is None:
            raise HTTPException(503, "Token storage is not configured")
        async with box.mutate:
            cloning_token.remove(box.token_file)
            if box.runtime.mode == "cloning" or box.restarting:
                box.request_restart()
        return box.status()

    @app.get("/health")
    def health():
        runtime = box.runtime
        ready = runtime.model is not None and runtime.error is None
        ready = ready and (
            runtime.model.has_voice_cloning == (runtime.mode == "cloning")
        )
        # Both modes must be able to speak the default voice (TASK-2664).
        ready = ready and "alba" in runtime.states
        return {
            "ready": ready,
            "model_ready": ready,
            "cloning_available": ready and runtime.mode == "cloning",
            "preset_available": ready and runtime.mode == "preset",
            "mode": runtime.mode,
            "device": "cpu" if ready else None,
            "model_revision": runtime.model_revision,
            "error": runtime.error,
        }

    @app.get("/v1/voices")
    def voices():
        runtime = box.runtime
        return {"voices": runtime.list_voices()}

    @app.post("/v1/voices", status_code=201)
    async def register(
        voice_id: Annotated[str, Form()],
        reference: Annotated[UploadFile, File()],
        source_label: Annotated[str, Form()],
        consent_attested: Annotated[bool, Form()],
    ):
        runtime = box.runtime
        if runtime.error or runtime.model is None or runtime.mode != "cloning":
            raise HTTPException(503, "Cloning is unavailable in this worker mode")
        if not runtime.slot.acquire(blocking=False):
            raise HTTPException(429, "Pocket busy", headers={"Retry-After": "1"})
        transferred = False
        try:
            data = await reference.read(MAX_REFERENCE_BYTES + 1)
            if not data:
                raise InvalidReference("Reference is empty")
            if len(data) > MAX_REFERENCE_BYTES:
                raise InvalidReference("Reference exceeds 20 MiB")

            def prepare():
                try:
                    return runtime.register(
                        voice_id, data, source_label, consent_attested
                    )
                finally:
                    runtime.slot.release()

            # Once launched, the worker exclusively owns the slot, even if the
            # caller disconnects before state preparation completes.
            future = asyncio.create_task(asyncio.to_thread(prepare))
            transferred = True
            return await asyncio.shield(future)
        except (InvalidReference, FileExistsError) as exc:
            raise HTTPException(
                409 if isinstance(exc, FileExistsError) else 422, str(exc)
            ) from exc
        finally:
            if not transferred:
                runtime.slot.release()
            await reference.close()

    @app.delete("/v1/voices/{voice_id}")
    def remove_voice(voice_id: str):
        try:
            box.runtime.remove(voice_id)
        except InvalidReference as exc:
            raise HTTPException(422, str(exc)) from exc
        except OSError as exc:
            raise HTTPException(500, "Voice files could not be deleted") from exc
        return {"voice_id": voice_id, "deleted": True}

    @app.post("/v1/synthesize")
    async def synthesize(body: SynthesisRequest, request: Request):
        runtime = box.runtime
        if runtime.error or runtime.model is None:
            raise HTTPException(503, "Pocket model unavailable")
        if runtime.model.has_voice_cloning != (runtime.mode == "cloning"):
            raise HTTPException(503, "Pocket model/voice mode mismatch")
        if body.voice_id not in runtime.states:
            raise HTTPException(404, "Voice unavailable or incompatible")
        if not body.text.strip():
            raise HTTPException(422, "Text must not be blank")
        if not runtime.slot.acquire(blocking=False):
            raise HTTPException(429, "Pocket busy", headers={"Retry-After": "1"})
        return start_stream(
            AudioWorker(runtime, body.voice_id, body.text),
            request,
            {
                "X-Pocket-Voice-State-Sha256": runtime.metadata[body.voice_id][
                    "state_sha256"
                ]
            },
        )

    @app.post("/v1/preview")
    async def preview(
        reference: Annotated[UploadFile, File()],
        text: Annotated[str, Form(min_length=1, max_length=400)],
        request: Request,
    ):
        """Speak `text` in the voice of an unregistered reference (TASK-1797).

        Ephemeral: the state lives only for this request and nothing is
        stored, so no consent attestation is recorded here; registration
        still requires one.
        """
        runtime = box.runtime
        if runtime.error or runtime.model is None or runtime.mode != "cloning":
            raise HTTPException(503, "Cloning is unavailable in this worker mode")
        if not text.strip():
            raise HTTPException(422, "Text must not be blank")
        try:
            data = await reference.read(MAX_REFERENCE_BYTES + 1)
        finally:
            await reference.close()
        if not data or len(data) > MAX_REFERENCE_BYTES:
            raise HTTPException(422, "Reference must be a nonempty WAV up to 20 MiB")
        if not runtime.slot.acquire(blocking=False):
            raise HTTPException(429, "Pocket busy", headers={"Retry-After": "1"})

        def prepare():
            try:
                return runtime.preview_state(data)
            except BaseException:
                runtime.slot.release()
                raise

        # The preparing thread owns the slot until it hands a state back; if
        # the caller goes away meanwhile, the unused state's slot is released.
        task = asyncio.create_task(asyncio.to_thread(prepare))
        try:
            state = await asyncio.shield(task)
        except asyncio.CancelledError:
            task.add_done_callback(_release_if_unused(runtime))
            raise
        except InvalidReference as exc:
            raise HTTPException(422, str(exc)) from exc
        except PocketUnavailable as exc:
            raise HTTPException(503, str(exc)) from exc
        return start_stream(AudioWorker(runtime, "", text, state=state), request, {})

    app.state.box = box
    return app


app = create_app()
