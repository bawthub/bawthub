"""ws /v1/tts/chat — streaming voice for the text chat page.

The browser opens one connection per chat session with the bot's voice
pinned in the query string, then submits complete sentences as the LLM
response streams in. Audio comes back as base64 opus deltas tagged with the
sentence's `seq`, encoded through a single continuous OpusOutput so
the client decodes one stream for the whole connection (same transport
format as the realtime voice call).

Reliability contract (the whole point of this endpoint vs. the realtime
pipeline):
  - Voice is strict-resolved at connect and per utterance. If the owning
    provider is unhealthy the client gets an explicit error event — never a
    fallback provider speaking in a different voice.
  - Each utterance has a first-audio deadline and a limit on silence between
    chunks, plus one retry if it failed before any audio was emitted. Nothing spins
    silently.
  - Utterances are synthesized sequentially (one moshi batch slot), as fast
    as the engine runs (~3.7x realtime, unpaced) — the browser buffers
    ahead, so playback is immune to later hiccups.

Client → server frames (JSON text):
  {"type": "speak", "seq": 3, "text": "Markdown; code and links aren't read."}
  {"type": "stop"}                  # cancel current + clear pending

Server → client frames (JSON text):
  {"type": "ready", "voice": "<voice id>"}
  {"type": "audio", "seq": 3, "delta": "<base64 opus>"}
  {"type": "word", "seq": 3, "text": "Hello", "at": 0.4}  # s into that seq
  {"type": "done", "seq": 3}
  {"type": "error", "seq": 3, "message": "..."}          # that seq skipped
  {"type": "error", "fatal": true, "message": "..."}     # connection over
"""

from __future__ import annotations

import asyncio
import base64
import json
import logging

import numpy as np
from fastapi import APIRouter, WebSocket, WebSocketDisconnect, status

from bawthub.constants import SAMPLES_PER_FRAME
from bawthub.llm.llm_utils import speech_text
from bawthub.tts.base_provider import TTSAudioChunk, word_fields
from bawthub.tts.local_library import router as local_library_router
from bawthub.tts.openai_speech_route import router as openai_speech_router
from bawthub.tts.opus_output import OpusOutput
from bawthub.tts.render_route import router as render_router
from bawthub.tts.settings import PlaybackSettings, get_store
from bawthub.tts.stream_route import router as stream_router
from bawthub.tts.utterance import (
    STREAM_WAIT_S,
    VoiceUnavailableError,
    select_voice_template,
    stream_utterance,
)
from bawthub.tts.voice_add_route import router as voice_add_router
from bawthub.tts.voice_speed import asked_speech_rate

logger = logging.getLogger(__name__)

router = APIRouter()

# Buffered speech shares the existing TTS router and strict provider contract.
router.include_router(render_router)
router.include_router(openai_speech_router)
router.include_router(stream_router)
router.include_router(voice_add_router)
router.include_router(local_library_router)

# Deadline to the first audio chunk of an utterance. Measured time on the
# live container is ~160ms; 10s means "the engine is wedged", not "slow".
FIRST_AUDIO_TIMEOUT_S = 10.0
# Longest silence between two chunks. Never a limit on the whole utterance:
# a long message is minutes of audio.
CHUNK_GAP_TIMEOUT_S = 20.0
# One retry, only if the failed attempt emitted no audio (a replay after
# partial audio would duplicate speech).
MAX_ATTEMPTS = 2


class _ConnectionState:
    def __init__(self, speech_rate: float | None = None) -> None:
        # The bot's own speed (TASK-4523); None follows the voice's.
        self.speech_rate = speech_rate
        self.queue: asyncio.Queue[dict] = asyncio.Queue()
        self.current: asyncio.Task | None = None

    def clear_pending(self) -> int:
        cleared = 0
        while not self.queue.empty():
            try:
                self.queue.get_nowait()
                cleared += 1
            except asyncio.QueueEmpty:
                break
        return cleared


async def _send_json(websocket: WebSocket, payload: dict) -> None:
    await websocket.send_text(json.dumps(payload))


@router.websocket("/v1/tts/chat")
async def tts_chat_route(websocket: WebSocket):
    await websocket.accept()

    voice = websocket.query_params.get("voice", "").strip()
    if not voice:
        await _send_json(
            websocket,
            {"type": "error", "fatal": True, "message": "voice query param required"},
        )
        await websocket.close(code=status.WS_1008_POLICY_VIOLATION)
        return

    # Strict-resolve at connect so the client learns immediately whether
    # this voice can be served — and by pinning here, every subsequent
    # utterance strict-resolves to the same owning provider or errors.
    try:
        await select_voice_template(voice, strict=True)
    except VoiceUnavailableError as exc:
        await _send_json(
            websocket, {"type": "error", "fatal": True, "message": exc.detail}
        )
        await websocket.close(code=status.WS_1011_INTERNAL_ERROR)
        return

    # Client-side makeup gain (applied as a WebAudio GainNode in the browser).
    # Cached read; degrades to defaults if the DB is unreachable.
    chat_gain = get_store().get(PlaybackSettings).chat_output_gain
    await _send_json(websocket, {"type": "ready", "voice": voice, "gain": chat_gain})

    state = _ConnectionState(asked_speech_rate(websocket))
    # One continuous opus stream per connection — the browser-side decoder
    # is initialized once and consumes utterances back to back.
    opus_writer = OpusOutput()

    try:
        async with asyncio.TaskGroup() as tg:
            tg.create_task(
                _receive_loop(websocket, state), name="tts_chat.receive_loop"
            )
            tg.create_task(
                _synth_loop(websocket, state, voice, opus_writer),
                name="tts_chat.synth_loop",
            )
    except* WebSocketDisconnect:
        pass
    except* Exception as eg:
        for exc in eg.exceptions:
            logger.exception("tts_chat connection error", exc_info=exc)
    finally:
        if state.current is not None:
            state.current.cancel()
        logger.info("tts_chat connection closed (voice=%s)", voice)


async def _receive_loop(websocket: WebSocket, state: _ConnectionState) -> None:
    while True:
        raw = await websocket.receive_text()
        try:
            msg = json.loads(raw)
        except json.JSONDecodeError:
            logger.warning("tts_chat: unparseable client frame: %.120s", raw)
            continue

        msg_type = msg.get("type")
        if msg_type == "speak":
            text = str(msg.get("text", "")).strip()
            seq = msg.get("seq")
            if not text or not isinstance(seq, int):
                logger.warning("tts_chat: malformed speak frame: %.120s", raw)
                continue
            state.queue.put_nowait({"seq": seq, "text": text})
        elif msg_type == "stop":
            cleared = state.clear_pending()
            if state.current is not None:
                state.current.cancel()
            logger.info("tts_chat: stop — cleared %d pending utterances", cleared)
        else:
            logger.warning("tts_chat: unknown client frame type %r", msg_type)


async def _synth_loop(
    websocket: WebSocket,
    state: _ConnectionState,
    voice: str,
    opus_writer: OpusOutput,
) -> None:
    while True:
        item = await state.queue.get()

        # Batch: drain any immediately-queued sentences and synthesize
        # them as one combined utterance. A single Moshi session over the
        # joined text produces continuous prosody across sentence
        # boundaries, eliminating the "broken-up words" artifact that
        # per-sentence session creation causes (TASK-265).
        extra_seqs: list[int] = []
        combined_text = item["text"]
        while not state.queue.empty():
            try:
                extra = state.queue.get_nowait()
                combined_text += "\n" + extra["text"]  # keeps markdown line starts
                extra_seqs.append(extra["seq"])
            except asyncio.QueueEmpty:
                break
        if extra_seqs:
            logger.debug(
                "tts_chat: batched %d sentences into one utterance (seq %d+%s)",
                1 + len(extra_seqs),
                item["seq"],
                extra_seqs,
            )

        synth_item = {
            "seq": item["seq"],
            "text": combined_text,
            "speech_rate": state.speech_rate,
        }
        task = asyncio.create_task(
            _synthesize_one(websocket, voice, synth_item, opus_writer),
            name=f"tts_chat.utterance.{item['seq']}",
        )
        state.current = task
        try:
            await task
        except asyncio.CancelledError:
            current = asyncio.current_task()
            if not task.cancelled() or (current is not None and current.cancelling()):
                # The loop itself is being cancelled (connection teardown);
                # the cancel also propagated into ``task``, so its
                # cancelled() alone can't distinguish this from a stop frame.
                raise
            # Utterance cancelled by a stop frame: push silence through the
            # encoder and discard the output so the next seq doesn't inherit
            # stale buffered audio.
            opus_writer.append_pcm(np.zeros(SAMPLES_PER_FRAME, dtype=np.float32))
        finally:
            state.current = None

        # Release flow-control for the extra seqs that were folded into
        # the combined utterance (their audio was included).
        for seq in extra_seqs:
            await _send_json(websocket, {"type": "done", "seq": seq})


async def _synthesize_one(
    websocket: WebSocket,
    voice: str,
    item: dict,
    opus_writer: OpusOutput,
) -> None:
    seq: int = item["seq"]
    text = await speech_text(item["text"])
    if not text:  # nothing but code or links
        await _send_json(websocket, {"type": "done", "seq": seq})
        return

    clock = asyncio.get_running_loop().time
    for attempt in range(MAX_ATTEMPTS):
        emitted_audio = False
        try:
            async with asyncio.timeout(
                STREAM_WAIT_S + FIRST_AUDIO_TIMEOUT_S
            ) as deadline:
                async for msg in stream_utterance(
                    voice,
                    text,
                    strict=True,
                    session_kwargs={"speech_rate": item.get("speech_rate")},
                    on_open=lambda limit=deadline: limit.reschedule(
                        clock() + FIRST_AUDIO_TIMEOUT_S
                    ),
                ):
                    if not isinstance(msg, TTSAudioChunk):
                        # Where each word falls, to read on from a tapped
                        # sentence (TASK-4196).
                        await _send_json(
                            websocket, {"type": "word", "seq": seq, **word_fields(msg)}
                        )
                        continue
                    emitted_audio = True
                    deadline.reschedule(clock() + CHUNK_GAP_TIMEOUT_S)
                    # append_pcm returns whatever opus bytes the encoder has
                    # ready (possibly empty due to frame buffering).
                    encoded = opus_writer.append_pcm(
                        np.array(msg.pcm, dtype=np.float32)
                    )
                    if encoded:
                        await _send_json(
                            websocket,
                            {
                                "type": "audio",
                                "seq": seq,
                                "delta": base64.b64encode(encoded).decode("ascii"),
                            },
                        )

            # Flush the encoder tail with one frame of silence so the last
            # words of the utterance aren't stuck in its lookahead buffer.
            encoded = opus_writer.append_pcm(
                np.zeros(SAMPLES_PER_FRAME, dtype=np.float32)
            )
            if encoded:
                await _send_json(
                    websocket,
                    {
                        "type": "audio",
                        "seq": seq,
                        "delta": base64.b64encode(encoded).decode("ascii"),
                    },
                )
            await _send_json(websocket, {"type": "done", "seq": seq})
            return

        except (asyncio.CancelledError, WebSocketDisconnect):
            raise
        except VoiceUnavailableError as exc:
            await _send_json(
                websocket, {"type": "error", "seq": seq, "message": exc.detail}
            )
            return
        except Exception as exc:
            retryable = not emitted_audio and attempt + 1 < MAX_ATTEMPTS
            logger.warning(
                "tts_chat: utterance seq=%d attempt=%d failed (%r); %s",
                seq,
                attempt + 1,
                exc,
                "retrying" if retryable else "giving up",
            )
            if retryable:
                continue
            if emitted_audio:
                # Partial audio went out — push silence through and discard
                # so the next utterance starts clean.
                opus_writer.append_pcm(np.zeros(SAMPLES_PER_FRAME, dtype=np.float32))
            await _send_json(
                websocket,
                {"type": "error", "seq": seq, "message": f"synthesis failed: {exc}"},
            )
            return


__all__ = ["router"]
