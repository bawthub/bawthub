import asyncio
import random
import time
from logging import getLogger
from typing import AsyncIterator, Literal, Union

import msgpack
import numpy as np
import websockets
from pydantic import BaseModel, TypeAdapter

from bawthub.constants import (
    FINAL_ONLY_STT_PROVIDERS,
    FRAME_TIME_SEC,
    GPU_STT_PROVIDERS,
    HEADERS,
    PAUSE_ATTACK_TIME,
    PAUSE_RELEASE_TIME,
    SAMPLES_PER_FRAME,
    SPEECH_TO_TEXT_PATH,
    STT_DELAY_SEC,
    STT_FALLBACK_SERVER,
    STT_PROVIDER,
    STT_SERVER,
)
from bawthub.exceptions import MissingServiceAtCapacity, MissingServiceUnavailable
from bawthub.service_discovery import ServiceWithStartup, find_instance
from bawthub.stream_types import audio_to_float32
from bawthub.stt.exponential_moving_average import ExponentialMovingAverage
from bawthub.timer import Stopwatch

logger = getLogger(__name__)

# How long shutdown waits for the reader to finish once the socket closed.
ITERATOR_FINISH_TIMEOUT_SEC = 2.0
# TASK-4225: the streaming recognizer drops or garbles a first word spoken in the
# very first frames, so each connection starts with about 1 s of silence. It is
# read faster than real time, and no clock here counts it.
LEAD_IN_FRAMES = 13


class STTWordMessage(BaseModel):
    type: Literal["Word"]
    text: str
    start_time: float


class STTPartialMessage(BaseModel):
    """TASK-3527: a revisable live guess (CPU STT); display only, never a word."""

    type: Literal["Partial"]
    text: str


class STTEndWordMessage(BaseModel):
    type: Literal["EndWord"]
    stop_time: float


class STTMarkerMessage(BaseModel):
    type: Literal["Marker"]
    id: int


class STTStepMessage(BaseModel):
    type: Literal["Step"]
    step_idx: int
    prs: list[float]


class STTErrorMessage(BaseModel):
    type: Literal["Error"]
    message: str


class STTReadyMessage(BaseModel):
    type: Literal["Ready"]


STTMessage = Union[
    STTWordMessage,
    STTPartialMessage,
    STTEndWordMessage,
    STTMarkerMessage,
    STTStepMessage,
    STTErrorMessage,
    STTReadyMessage,
]
STTMessageAdapter = TypeAdapter(STTMessage)


async def connect_stt() -> "SpeechToText":
    if not STT_SERVER:
        raise MissingServiceUnavailable("stt")
    if STT_FALLBACK_SERVER is None:
        return await find_instance("stt", SpeechToText)
    try:
        return await find_instance("stt", SpeechToText, max_trials=1)
    except Exception as exc:
        # Only try the fallback before any samples have been sent. Never
        # replay a live stream into a different recognizer mid-utterance.
        logger.warning("Native STT unavailable (%s); trying Vosk", type(exc).__name__)
        return await find_instance(
            "stt-fallback", lambda url: SpeechToText(url, provider="vosk")
        )


class SpeechToText(ServiceWithStartup):
    def __init__(
        self,
        stt_instance: str = STT_SERVER,
        delay_sec: float = STT_DELAY_SEC,
        *,
        provider: str | None = None,
    ):
        self.stt_instance = stt_instance
        self.provider = STT_PROVIDER if provider is None else provider
        self.delay_sec = delay_sec
        self.websocket: websockets.ClientConnection | None = None
        self._gpu_work_id: str | None = None
        self.sent_samples = 0
        self.received_words = 0
        # TASK-3474: monotonic time of the last Step consumed, so a deaf call
        # can tell a stalled reader from a recognizer that hears no words.
        self.last_step_at: float | None = None
        # TASK-4544: the last word it gave us; a replay goes on from there.
        self.last_word: STTWordMessage | None = None
        self.lead_in_sec = 0.0  # silence sent before the caller's audio
        self.current_time = -STT_DELAY_SEC
        self.time_since_first_audio_sent = Stopwatch(autostart=False)
        self.waiting_first_step: bool = True

        # In our case, attack  = from speaking to not speaking
        #              release = from not speaking to speaking
        self.pause_prediction = ExponentialMovingAverage(
            attack_time=PAUSE_ATTACK_TIME,
            release_time=PAUSE_RELEASE_TIME,
            initial_value=1.0,
        )

        self.shutdown_complete = asyncio.Event()
        # __aiter__ is an async generator: its finally (which sets
        # shutdown_complete) only runs if iteration actually started.
        self._iteration_started = False

    async def send_audio(self, audio: np.ndarray) -> None:
        if audio.ndim != 1:
            raise ValueError(f"Expected 1D array, got {audio.shape=}")

        if audio.dtype != np.float32:
            audio = audio_to_float32(audio)

        self.sent_samples += len(audio)
        self.time_since_first_audio_sent.start_if_not_started()

        await self._send({"type": "Audio", "pcm": audio.tolist()})

    async def send_marker(self, id: int) -> None:
        await self._send({"type": "Marker", "id": id})

    async def send_prompt(self, text: str) -> None:
        """Bias the next utterances toward the bot's last reply (Whisper only)."""
        if self.provider == "whisper":
            await self._send({"type": "Prompt", "text": text})

    async def _send(self, data: dict) -> None:
        """Send an arbitrary message to the STT server."""
        to_send = msgpack.packb(data, use_bin_type=True, use_single_float=True)

        if self.websocket:
            await self.websocket.send(to_send)
        else:
            logger.warning("STT websocket not connected")

    async def _send_lead_in(self) -> None:
        if self.provider in FINAL_ONLY_STT_PROVIDERS:
            return  # they read whole utterances, not frame by frame
        for _ in range(LEAD_IN_FRAMES):
            await self._send({"type": "Audio", "pcm": [0.0] * SAMPLES_PER_FRAME})
        self.lead_in_sec = LEAD_IN_FRAMES * FRAME_TIME_SEC
        self.current_time -= self.lead_in_sec

    def _release_gpu_work(self) -> None:
        if self._gpu_work_id is not None:
            from bawthub.voice_sessions import voice_sessions

            voice_sessions.end_gpu_work(self._gpu_work_id)
            self._gpu_work_id = None

    async def start_up(self):
        from bawthub.voice_sessions import voice_sessions

        if self._gpu_work_id is not None or self.websocket is not None:
            raise RuntimeError(
                "STT connection is already active or needs reconciliation"
            )
        # GPU remains the default, including external Moshi and Whisper. The
        # CPU adapter must not claim GPU work or reset the GPU TTS idle clock.
        if self.provider in GPU_STT_PROVIDERS:
            self._gpu_work_id = voice_sessions.begin_gpu_work()
        try:
            logger.info(f"Connecting to STT {self.stt_instance}...")
            self.websocket = await websockets.connect(
                self.stt_instance + SPEECH_TO_TEXT_PATH, additional_headers=HEADERS
            )
            logger.info("Connected to STT")
            message_bytes = await self.websocket.recv()
            message_dict = msgpack.unpackb(message_bytes)  # type: ignore
            message = STTMessageAdapter.validate_python(message_dict)
            if isinstance(message, STTReadyMessage):
                await self._send_lead_in()
                return
            if isinstance(message, STTErrorMessage):
                raise MissingServiceAtCapacity("stt")
            raise RuntimeError(f"Expected ready or error message, got {message.type}")
        except BaseException as exc:
            logger.error("Error during STT startup: %r", exc)
            try:
                if self.websocket is not None:
                    await self.websocket.close()
                    self.websocket = None
            finally:
                # A failed close leaves a possibly live socket. Retain the
                # claim until an operator or later shutdown confirms release.
                if self.websocket is None:
                    self._release_gpu_work()
            raise

    async def shutdown(self):
        logger.info("Shutting down STT, receiving last messages")
        if not self.websocket:
            self._release_gpu_work()
            if self.shutdown_complete.is_set():
                return
            raise RuntimeError("STT websocket not connected")
        try:
            await self.websocket.close()
            self.websocket = None
            if self._iteration_started:
                # TASK-3474: a reader stuck mid-word never finishes the
                # iterator; the socket is closed, so don't wait forever.
                try:
                    await asyncio.wait_for(
                        self.shutdown_complete.wait(), ITERATOR_FINISH_TIMEOUT_SEC
                    )
                except TimeoutError:
                    logger.warning("STT reader did not finish; socket is closed")
        finally:
            # Only release when the socket actually closed. An interrupted
            # close leaves its outcome uncertain and must veto a park.
            if self.websocket is None:
                self._release_gpu_work()

        logger.info("STT shutdown() finished")

    async def __aiter__(
        self,
    ) -> AsyncIterator[STTWordMessage | STTPartialMessage | STTMarkerMessage]:
        if not self.websocket:
            raise RuntimeError("STT websocket not connected")

        self._iteration_started = True
        my_id = random.randint(1, int(1e9))

        # The pause prediction is all over the place in the first few steps, so ignore.
        n_steps_to_wait = 12

        try:
            async for message_bytes in self.websocket:
                data = msgpack.unpackb(message_bytes)  # type: ignore
                logger.debug(f"{my_id} {self.pause_prediction.value} got {data}")
                message: STTMessage = STTMessageAdapter.validate_python(data)

                match message:
                    case STTWordMessage():
                        self.received_words += 1
                        message.start_time = max(
                            0.0, message.start_time - self.lead_in_sec
                        )
                        yield message
                        # Only now: a word cut off while it is being handled
                        # has not been heard.
                        if message.text:
                            self.last_word = message
                    case STTPartialMessage():
                        yield message
                    case STTEndWordMessage():
                        continue
                    case STTStepMessage():
                        self.current_time += FRAME_TIME_SEC
                        self.last_step_at = time.monotonic()
                        if (
                            self.waiting_first_step
                            and self.time_since_first_audio_sent.started
                        ):
                            self.waiting_first_step = False
                        if n_steps_to_wait > 0:
                            n_steps_to_wait -= 1
                        else:
                            self.pause_prediction.update(
                                dt=FRAME_TIME_SEC, new_value=message.prs[2]
                            )
                    case STTMarkerMessage():
                        yield message
                    case STTReadyMessage():
                        continue
                    case _:
                        # Not sure why Pyright complains about non-exhaustive match
                        raise ValueError(f"Unknown message: {message}")

        except websockets.ConnectionClosedOK:
            # The server closes the connection once we send \0, and this actually shows
            # up as a websockets.ConnectionClosedError.
            pass
        finally:
            # Iteration can end while the websocket remains open (including a
            # cancelled consumer). Keep the admission claim until shutdown
            # actually closes the socket; otherwise park could stop live STT.
            self.shutdown_complete.set()
