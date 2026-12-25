"""Pocket CPU worker adapter. No Torch/model dependencies in the voice backend.

Pocket streams audio, not text input: a bounded phrase policy is explicit here.
Cloned identities are strict; errors never silently select another voice.
"""

from __future__ import annotations

import asyncio
import contextlib
import time
from typing import Any, AsyncGenerator, AsyncIterator

import httpx
import numpy as np

from bawthub.tts.base_provider import (
    BaseTTSProvider,
    ProviderStatus,
    TTSAudioChunk,
    TTSMessage,
    TTSProviderError,
    TTSWordTiming,
    VoiceInfo,
)
from bawthub.tts.pocket_segments import (
    JOIN_KEPT_S,
    PocketTextBuffer,
    SilenceTrimmer,
    pause_after,
)
from bawthub.tts.realtime_queue import DEFAULT_LEAD_S
from bawthub.tts.settings.models import PocketSettings, PocketVoiceConfig
from bawthub.tts.settings.store import get_store

# Pocket 3.3.0 emits a repeatable impulse in the first 2 ms of EVERY model
# invocation, before speech. Enhanced clones have 0.6–1s of leading silence,
# so this otherwise tiny impulse becomes an isolated audible click. Suppress
# just the worker's pre-roll, not the actual speech onset or the Opus stream.
POCKET_STARTUP_TICK_SAMPLES = 48  # 2 ms at the worker's fixed 24 kHz
POCKET_BUSY_WAIT_S = 30.0  # queue behind another client's segment this long
POCKET_BUSY_RETRY_S = 0.1
# An unfinished sentence is cut at a comma only when the speech already made has
# this long left to play: time for the next piece's first sound, with slack.
POCKET_NEXT_PIECE_S = 1.0


class _StaleReceipt(TTSProviderError):
    """The worker spoke under a different receipt than the stored one."""


class PocketTTSProvider(BaseTTSProvider):
    exact_voice_required = True

    @property
    def provider_name(self) -> str:
        return "pocket"

    def __init__(
        self,
        *,
        settings: PocketSettings | None = None,
        voice: str | None = None,
        paced: bool = True,
        lead_s: float = DEFAULT_LEAD_S,
        transport: httpx.AsyncBaseTransport | None = None,
    ):
        self._settings_override = settings
        self.voice = voice
        self.paced = paced
        self._lead_s = lead_s
        self._transport = transport
        self._client: httpx.AsyncClient | None = None
        self._worker: asyncio.Task | None = None
        self._input: asyncio.Queue[str | None] = asyncio.Queue(maxsize=4096)
        self._queued_chars = 0
        self._output: asyncio.Queue[TTSMessage | Exception | None] = asyncio.Queue(
            maxsize=32
        )
        self._closed = False
        self._eos = False
        self._detail: str | None = None
        self._cloning = False
        self.received_samples = 0
        self.received_samples_yielded = 0
        self._play_end = 0.0  # when the speech made so far will have played
        self._pause_s = 0.0  # pause owed before the next piece

    @property
    def settings(self) -> PocketSettings:
        return self._settings_override or get_store().get(PocketSettings)

    def owns_voice(self, voice_id: str) -> bool:
        # Reserve the namespace even when a voice was removed/disabled. Never
        # reinterpret a missing clone ID as a Moshi file or cloud voice.
        return voice_id.startswith("pocket:")

    @property
    def available_voices(self) -> list[VoiceInfo]:
        return [
            VoiceInfo(
                id=v.voice_id,
                name=v.name,
                provider=self.provider_name,
                description=(
                    "Published preset · CPU synthesis"
                    if v.config.get("source_kind")
                    in ("published_preset_embedding", "bundled_preset_state")
                    else "Cloned voice · CPU synthesis"
                ),
                extras={"requires_gpu": False, **v.config},
            )
            for v in get_store().voices("pocket")
            if v.enabled
        ]

    def _http(self) -> httpx.AsyncClient:
        return httpx.AsyncClient(
            base_url=self.settings.service_url,
            timeout=httpx.Timeout(60, connect=3),
            transport=self._transport,
        )

    async def _probe_availability(self) -> bool:
        if not self.settings.enabled:
            self._cloning = False
            self._detail = "Disabled; Moshi remains available"
            return False
        try:
            async with self._http() as client:
                response = await client.get("/health", timeout=3)
                response.raise_for_status()
                state = response.json()
                ready = state.get("model_ready") is True and (
                    state.get("cloning_available") is True
                    or state.get("preset_available") is True
                )
                # TASK-2658: a preset-only worker speaks its published voices
                # but cannot copy one from a recording; the UI must not offer it.
                self._cloning = ready and state.get("cloning_available") is True
                self._detail = (
                    None
                    if ready
                    else "Pocket model unavailable (no voice substitution)"
                )
                return ready
        except Exception:
            self._cloning = False
            self._detail = "Pocket CPU worker is unreachable or unhealthy"
            return False

    def describe_status(self) -> ProviderStatus:
        return ProviderStatus(
            name=self.provider_name,
            configured=self.settings.enabled,
            healthy=self.is_available,
            voice_count=len(self.available_voices),
            endpoint=self.settings.service_url,
            detail=self._detail,
            extras={
                "requires_gpu": False,
                "word_timings": "estimated",
                "text_streaming": "bounded phrases",
                "stt_requires_gpu": True,
                "cloning": self._cloning,
            },
        )

    def new_session(
        self, *, voice: str | None = None, **kwargs: Any
    ) -> PocketTTSProvider:
        return PocketTTSProvider(
            settings=self.settings.model_copy(),
            voice=voice,
            paced=kwargs.get("paced", True),
            lead_s=kwargs.get("lead_s", DEFAULT_LEAD_S),
            transport=self._transport,
        )

    async def _connect(self) -> None:
        if not self.settings.enabled:
            raise TTSProviderError("Pocket provider is disabled")
        row = get_store().voice("pocket", self.voice or "")
        if row is None or not row.enabled:
            raise TTSProviderError(
                "The selected call voice is unavailable: its Pocket clone "
                "is missing or disabled. Choose another voice."
            )
        self._voice_config = PocketVoiceConfig.model_validate(row.config)
        self._client = self._http()
        self._worker = asyncio.create_task(self._run(), name="pocket-tts-session")

    async def _disconnect(self) -> None:
        if self._closed:
            return
        self._closed = True
        if self._worker:
            self._worker.cancel()
            with contextlib.suppress(asyncio.CancelledError):
                await self._worker
        if self._client:
            await self._client.aclose()
        # Interruption never flushes text or drains queued speech to the caller.
        while not self._output.empty():
            self._output.get_nowait()
        while not self._input.empty():
            self._input.get_nowait()
        self._output.put_nowait(None)

    async def send(self, text: str) -> None:
        if self._closed or self._eos or self._worker is None:
            raise TTSProviderError("Pocket session is not accepting text")
        if not text:
            return
        if len(text) + self._queued_chars > 16000:
            raise ValueError("Pocket queued text exceeds 16000 characters")
        # No strip/trailing-space injection here: callers can send subwords.
        try:
            self._input.put_nowait(text)
            self._queued_chars += len(text)
        except asyncio.QueueFull as exc:
            raise TTSProviderError(
                "Pocket input backlog exceeded; cancel this utterance"
            ) from exc

    async def send_eos(self) -> None:
        if self._closed or self._eos:
            return
        self._eos = True
        try:
            self._input.put_nowait(None)
        except asyncio.QueueFull as exc:
            raise TTSProviderError("Pocket input backlog exceeded") from exc

    async def _run(self) -> None:
        buffer = PocketTextBuffer(self.settings.segment_chars)
        wait_s = self.settings.flush_after_ms / 1000
        waiting_since: float | None = None
        final = False
        try:
            while True:
                # Drain already-arrived text before deciding a phrase boundary.
                while not final and not self._input.empty():
                    value = self._input.get_nowait()
                    if value is None:
                        final = True
                    else:
                        self._queued_chars -= len(value)
                        buffer.add(value)
                        waiting_since = waiting_since or time.monotonic()
                # Give the sentence time to finish, longer while speech is still
                # playing: nobody hears that wait.
                deadline = waiting_since and max(
                    waiting_since + wait_s, self._play_end - POCKET_NEXT_PIECE_S
                )
                timed = deadline is not None and time.monotonic() >= deadline
                segment = buffer.pop(timed=timed, final=final)
                if segment:
                    prepared = self.prepare_text(segment)
                    if prepared:
                        await self._synthesize(prepared)
                        self._pause_s = pause_after(segment)
                    waiting_since = time.monotonic() if buffer.pending else None
                    continue
                if final:
                    break
                # If the timer fired with no place to cut, wait for more text
                # instead of repeatedly firing a zero-duration timeout.
                timeout = (
                    max(0.001, deadline - time.monotonic())
                    if deadline and not timed
                    else None
                )
                try:
                    value = await asyncio.wait_for(self._input.get(), timeout)
                except TimeoutError:
                    continue
                if value is None:
                    final = True
                else:
                    self._queued_chars -= len(value)
                    buffer.add(value)
                    waiting_since = waiting_since or time.monotonic()
        except Exception as exc:
            failure = (
                exc
                if isinstance(exc, TTSProviderError)
                else TTSProviderError(
                    "Pocket speech generation failed. Reconnect or select another voice."
                )
            )
            await self._output.put(failure)
        await self._output.put(None)

    @contextlib.asynccontextmanager
    async def _open_synthesis(self, text: str) -> AsyncGenerator[httpx.Response, None]:
        """Open a synthesis stream, waiting while the single-slot worker is busy.

        The worker holds one slot per segment, so another client speaking the
        same reply (a second open tab) briefly returns 429. Queue behind it
        instead of failing the whole utterance; give up only after
        POCKET_BUSY_WAIT_S, when the 429 response is yielded to the caller.
        """
        assert self._client is not None
        deadline = time.monotonic() + POCKET_BUSY_WAIT_S
        while True:
            async with self._client.stream(
                "POST",
                "/v1/synthesize",
                json={"voice_id": self._voice_config.voice_id, "text": text},
            ) as response:
                if response.status_code != 429 or time.monotonic() >= deadline:
                    yield response
                    return
            await asyncio.sleep(POCKET_BUSY_RETRY_S)

    async def _synthesize(self, text: str) -> None:
        try:
            await self._synthesize_once(text)
        except _StaleReceipt:
            # A cloning-mode switch or worker reload re-issued this voice's
            # receipt (TASK-2894). Adopt the worker's current one and retry
            # once; nothing was emitted yet, and the voice ID is unchanged.
            if not await self._refresh_receipt():
                raise TTSProviderError(
                    "This Pocket voice isn't available in the voice worker's "
                    "current mode. Choose another voice."
                ) from None
            await self._synthesize_once(text)

    async def _refresh_receipt(self) -> bool:
        from bawthub.tts.pocket_admin import refresh_receipts

        assert self._client is not None
        try:
            await refresh_receipts(self._client)
        except (httpx.HTTPError, ValueError):
            return False
        row = get_store().voice("pocket", self.voice or "")
        if row is None or not row.enabled:
            return False
        config = PocketVoiceConfig.model_validate(row.config)
        if config == self._voice_config:
            return False
        self._voice_config = config
        return True

    async def _emit(self, pcm: np.ndarray) -> None:
        # Small messages reduce interruption latency.
        for start in range(0, len(pcm), 1920):
            part = pcm[start : start + 1920]
            self.received_samples += len(part)
            self._play_end = max(self._play_end, time.monotonic()) + len(part) / 24000
            await self._output.put(TTSAudioChunk(pcm=part.tolist(), sample_rate=24000))

    async def _synthesize_once(self, text: str) -> None:
        assert self._client is not None
        trimmer = SilenceTrimmer()
        received = False
        words = text.split()
        word_index = 0
        word_start = self.received_samples / 24000
        startup_samples_suppressed = 0
        async with self._open_synthesis(text) as response:
            if response.status_code == 429:
                raise TTSProviderError(
                    "Pocket CPU worker is busy; try again after the active utterance"
                )
            if response.status_code != 200:
                raise TTSProviderError(
                    f"Pocket synthesis failed ({response.status_code}); no fallback voice used"
                )
            if (
                response.headers.get("x-audio-format") != "pcm_f32le"
                or response.headers.get("x-audio-sample-rate") != "24000"
                or response.headers.get("x-audio-channels") != "1"
            ):
                raise TTSProviderError(
                    "Pocket worker returned an incompatible audio format"
                )
            if (
                response.headers.get("x-pocket-model-revision")
                != self._voice_config.model_revision
            ):
                raise _StaleReceipt(
                    "Pocket voice state/model revision mismatch; no substitute voice used"
                )
            if (
                response.headers.get("x-pocket-voice-state-sha256")
                != self._voice_config.state_sha256
            ):
                raise _StaleReceipt(
                    "Pocket voice state checksum mismatch; no substitute voice used"
                )
            remainder = b""
            async for data in response.aiter_bytes():
                remainder += data
                while len(remainder) >= 4:
                    size = min(len(remainder) // 4 * 4, 1920 * 4)
                    pcm = np.frombuffer(remainder[:size], dtype="<f4")
                    remainder = remainder[size:]
                    if not np.isfinite(pcm).all():
                        raise TTSProviderError("Pocket worker returned invalid PCM")
                    # Pocket yields unconstrained decoder floats: occasional
                    # finite peaks exceed full scale. Enforce TTSAudioChunk's
                    # [-1, 1] contract without aborting otherwise valid speech.
                    # Clip, don't normalize each chunk (which would pump gain).
                    pcm = np.clip(pcm, -1.0, 1.0)
                    if startup_samples_suppressed < POCKET_STARTUP_TICK_SAMPLES:
                        count = min(
                            len(pcm),
                            POCKET_STARTUP_TICK_SAMPLES - startup_samples_suppressed,
                        )
                        pcm = pcm.copy()  # never mutate a view of the HTTP buffer
                        pcm[:count] = 0.0
                        startup_samples_suppressed += count
                    received = True
                    speech = trimmer.feed(pcm)
                    if not len(speech):
                        continue
                    if self._pause_s:
                        pause = round(max(0.0, self._pause_s - JOIN_KEPT_S) * 24000)
                        await self._emit(np.zeros(pause, dtype=np.float32))
                        self._pause_s = 0.0
                        word_start = self.received_samples / 24000
                    await self._emit(speech)
                    # Timings are explicitly estimated, not forced alignment.
                    # Emit only words supported by audio already generated.
                    end = self.received_samples / 24000
                    while word_index < len(words):
                        duration = (len(words[word_index]) + 1) / 14
                        if word_start + duration > end:
                            break
                        await self._output.put(
                            TTSWordTiming(
                                text=words[word_index] + " ",
                                start_s=word_start,
                                stop_s=word_start + duration,
                            )
                        )
                        word_start += duration
                        word_index += 1
            if remainder:
                raise TTSProviderError("Pocket worker returned truncated PCM")
        if not received:
            raise TTSProviderError("Pocket worker returned no audio")
        await self._emit(trimmer.finish())
        end = self.received_samples / 24000
        remaining = words[word_index:]
        weights = sum(len(w) + 1 for w in remaining)
        for word in remaining:
            stop = word_start + (end - word_start) * (len(word) + 1) / weights
            await self._output.put(
                TTSWordTiming(text=word + " ", start_s=word_start, stop_s=stop)
            )
            weights -= len(word) + 1
            word_start = stop

    async def __aiter__(self) -> AsyncIterator[TTSMessage]:
        started: float | None = None
        while not self._closed:
            message = await self._output.get()
            if message is None:
                return
            if isinstance(message, Exception):
                raise message
            if isinstance(message, TTSAudioChunk):
                if started is None:
                    started = time.monotonic()
                if self.paced:
                    await asyncio.sleep(
                        max(
                            0,
                            started
                            + self.received_samples_yielded / 24000
                            - self._lead_s
                            - time.monotonic(),
                        )
                    )
                if self._closed:
                    return
                self.received_samples_yielded += len(message.pcm)
            yield message
