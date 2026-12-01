import asyncio
import importlib
import logging
import os
import time as _time
from contextlib import asynccontextmanager
from dataclasses import dataclass
from typing import Any

import msgpack
import numpy as np
import pysbd
from fastapi import FastAPI, WebSocket, WebSocketDisconnect
from fastapi.responses import JSONResponse

TARGET_SAMPLE_RATE = int(os.environ.get("KOKORO_SAMPLE_RATE", "24000"))
DEFAULT_VOICE = os.environ.get("KOKORO_DEFAULT_VOICE", "af_heart")
DEFAULT_LANG_CODE = os.environ.get("KOKORO_LANG_CODE", "a")
CHUNK_SIZE = int(os.environ.get("KOKORO_STREAM_CHUNK_SIZE", "1920"))
# Hard ceiling: flush even without a sentence boundary after this many words
MAX_BUFFER_WORDS = int(os.environ.get("KOKORO_MAX_BUFFER_WORDS", "25"))

logger = logging.getLogger(__name__)
logging.basicConfig(level=logging.INFO)

_engine: "KokoroEngine | None" = None
_segmenter = pysbd.Segmenter(language="en", clean=False)


def _normalize_voice_name(voice: str | None) -> str:
    if not voice:
        return DEFAULT_VOICE
    if "/" in voice or "." in voice:
        return DEFAULT_VOICE
    return voice


@dataclass
class KokoroEngine:
    pipeline: Any
    sample_rate: int

    @staticmethod
    def create(lang_code: str) -> "KokoroEngine":
        # Kokoro is installed only in the adapter image, not the backend env.
        pipeline = importlib.import_module("kokoro").KPipeline(lang_code=lang_code)
        sample_rate = int(getattr(pipeline, "sample_rate", TARGET_SAMPLE_RATE))
        return KokoroEngine(pipeline=pipeline, sample_rate=sample_rate)

    def synthesize(self, text: str, voice: str) -> np.ndarray:
        """Synthesize text and return float32 PCM at TARGET_SAMPLE_RATE."""
        all_audio: list[np.ndarray] = []
        for result in self.pipeline(text=text, voice=voice):
            if result.audio is None:
                continue
            audio_np = np.asarray(result.audio, dtype=np.float32).reshape(-1)
            if audio_np.size:
                all_audio.append(audio_np)

        if not all_audio:
            return np.zeros(0, dtype=np.float32)

        full = np.concatenate(all_audio)
        if self.sample_rate != TARGET_SAMPLE_RATE:
            ratio = TARGET_SAMPLE_RATE / self.sample_rate
            out_len = max(1, int(round(full.shape[0] * ratio)))
            full = np.interp(
                np.linspace(0, 1, out_len),
                np.linspace(0, 1, full.shape[0]),
                full.astype(np.float64),
            ).astype(np.float32)
        return full


@asynccontextmanager
async def lifespan(app: FastAPI):
    global _engine
    logger.info("Initializing Kokoro engine at startup (lang=%s)...", DEFAULT_LANG_CODE)
    _engine = await asyncio.to_thread(KokoroEngine.create, DEFAULT_LANG_CODE)
    logger.info("Kokoro engine ready (sample_rate=%d)", _engine.sample_rate)
    yield


app = FastAPI(lifespan=lifespan)


@app.get("/")
def root() -> dict[str, str]:
    return {"message": "Kokoro TTS adapter server"}


@app.get("/api/build_info", response_model=None)
async def build_info() -> dict[str, Any] | JSONResponse:
    if _engine is None:
        return JSONResponse(
            status_code=503,
            content={"status": "initializing"},
        )
    return {
        "backend": "kokoro-adapter",
        "sample_rate": TARGET_SAMPLE_RATE,
        "chunk_size": CHUNK_SIZE,
        "default_voice": DEFAULT_VOICE,
        "engine_initialized": True,
    }


@app.websocket("/api/tts_streaming")
async def tts_streaming(websocket: WebSocket):
    await websocket.accept()

    voice = _normalize_voice_name(websocket.query_params.get("voice"))

    if _engine is None:
        await websocket.send_bytes(
            msgpack.packb(
                {"type": "Error", "message": "Engine not ready"}, use_bin_type=True
            )
        )
        await websocket.close()
        return

    engine = _engine
    await websocket.send_bytes(msgpack.packb({"type": "Ready"}, use_bin_type=True))

    # ---- producer / consumer via an asyncio.Queue ----
    # The receive loop puts clause-sized text chunks into the queue.
    # The synthesis loop pulls chunks, synthesizes, and streams audio back.
    text_queue: asyncio.Queue[str | None] = asyncio.Queue()
    word_buffer: list[str] = []

    async def _enqueue_complete_sentences() -> None:
        """Use pysbd to find complete sentence boundaries in the buffer.

        Enqueues each complete sentence for synthesis and keeps any trailing
        incomplete fragment in word_buffer for more words to arrive.
        """
        nonlocal word_buffer
        if not word_buffer:
            return
        full_text = " ".join(word_buffer)
        sentences = _segmenter.segment(full_text)
        if len(sentences) <= 1:
            # No boundary found yet — keep buffering unless we hit the hard cap
            if len(word_buffer) >= MAX_BUFFER_WORDS:
                word_buffer = []
                await text_queue.put(full_text)
            return
        # Enqueue all complete sentences, keep last (possibly incomplete) fragment
        for sent in sentences[:-1]:
            s = sent.strip()
            if s:
                await text_queue.put(s)
        remainder = sentences[-1].strip()
        word_buffer = list(remainder.split()) if remainder else []

    async def _flush_all() -> None:
        """Flush everything remaining in the buffer (e.g. on Eos)."""
        nonlocal word_buffer
        if word_buffer:
            text = " ".join(word_buffer)
            word_buffer = []
            await text_queue.put(text)

    async def _receive_loop() -> None:
        """Read messages from the backend, buffer words, enqueue sentence-sized text."""
        nonlocal word_buffer
        try:
            while True:
                raw = await websocket.receive_bytes()
                msg = msgpack.unpackb(raw)
                t = msg.get("type")

                if t == "Voice":
                    continue
                if t == "Eos":
                    await _flush_all()
                    await text_queue.put(None)  # signal synth loop: no more text
                    # Keep reading — backend may send more or disconnect
                    continue
                if t != "Text":
                    continue

                word = str(msg.get("text", "")).strip()
                if not word:
                    continue
                word_buffer.append(word)
                await _enqueue_complete_sentences()
        except WebSocketDisconnect:
            await _flush_all()
            await text_queue.put(None)

    recv_task: asyncio.Task[None] | None = None

    async def _synth_loop() -> None:
        """Pull text chunks from queue, synthesize, stream audio back at ~real-time pace."""
        sent_samples = 0
        start_wall: float | None = None
        # How far ahead of real-time we're allowed to be (seconds).
        # Enough to prevent stuttering, small enough to keep the websocket alive
        # through the backend's RealtimeQueue drain path.
        LEAD_SEC = 0.5

        while True:
            text = await text_queue.get()
            if text is None:
                logger.info(
                    "Synth loop finished, total sent: %d samples (%.2fs)",
                    sent_samples,
                    sent_samples / TARGET_SAMPLE_RATE,
                )
                # Moshi clients end their stream on socket close (there is no
                # server-side Eos frame): stop reading and close.
                if recv_task is not None:
                    recv_task.cancel()
                try:
                    await websocket.close()
                except RuntimeError:
                    pass  # client already disconnected
                return

            logger.info("Synth: %r (voice=%s)", text[:80], voice)
            try:
                audio = await asyncio.to_thread(engine.synthesize, text, voice)
            except Exception as exc:
                logger.exception("Synthesis error: %s", exc)
                await websocket.send_bytes(
                    msgpack.packb(
                        {"type": "Error", "message": str(exc)}, use_bin_type=True
                    )
                )
                continue

            if audio.size == 0:
                logger.warning("0 samples for: %r", text[:60])
                continue

            start_s = sent_samples / TARGET_SAMPLE_RATE
            stop_s = (sent_samples + audio.shape[0]) / TARGET_SAMPLE_RATE

            await websocket.send_bytes(
                msgpack.packb(
                    {
                        "type": "Text",
                        "text": text,
                        "start_s": start_s,
                        "stop_s": stop_s,
                    },
                    use_bin_type=True,
                )
            )

            if start_wall is None:
                start_wall = _time.monotonic()

            for i in range(0, audio.shape[0], CHUNK_SIZE):
                chunk = audio[i : i + CHUNK_SIZE]
                await websocket.send_bytes(
                    msgpack.packb(
                        {"type": "Audio", "pcm": chunk.tolist()}, use_bin_type=True
                    )
                )
                sent_samples += chunk.shape[0]

                # Pace: don't get more than LEAD_SEC ahead of real-time
                audio_time = sent_samples / TARGET_SAMPLE_RATE
                wall_elapsed = _time.monotonic() - start_wall
                ahead = audio_time - wall_elapsed
                if ahead > LEAD_SEC:
                    await asyncio.sleep(ahead - LEAD_SEC)

            logger.info(
                "Sent %d samples (%.2fs) for: %r",
                audio.shape[0],
                audio.shape[0] / TARGET_SAMPLE_RATE,
                text[:60],
            )

    # Run both loops concurrently; when receive ends the synth loop drains remaining items.
    try:
        async with asyncio.TaskGroup() as tg:
            recv_task = tg.create_task(_receive_loop())
            tg.create_task(_synth_loop())
    except* WebSocketDisconnect:
        pass
