"""Moshi TTS provider.

Wraps Kyutai's `moshi-server` websocket protocol behind the provider-agnostic
`BaseTTSProvider` interface. The on-the-wire protocol (msgpack over websockets)
is identical to what BawtHub used before the registry refactor; only the
external surface has changed.
"""

from __future__ import annotations

import asyncio
import urllib.parse
from logging import getLogger
from typing import Annotated, Any, AsyncIterator, Callable, Literal, Union, cast

import msgpack
import websockets
from pydantic import BaseModel, Field, TypeAdapter

import bawthub.openai_realtime_api_events as ora
from bawthub.constants import (
    FRAME_TIME_SEC,
    SAMPLE_RATE,
    TEXT_TO_SPEECH_PATH,
)
from bawthub.exceptions import MissingServiceAtCapacity
from bawthub.recorder import Recorder
from bawthub.timer import Stopwatch
from bawthub.tts.base_provider import (
    BaseTTSProvider,
    ProviderStatus,
    TTSAudioChunk,
    TTSMessage,
    TTSProviderError,
    TTSWordTiming,
    VoiceInfo,
)
from bawthub.tts.moshi_server import (
    DEFAULT_API_KEY,
    LOCAL,
    MoshiServer,
    current_moshi_server,
)
from bawthub.tts.realtime_queue import RealtimeQueue
from bawthub.websocket_utils import WebsocketState

logger = getLogger(__name__)


# ---------------------------------------------------------------------------
# Moshi-specific wire protocol
# ---------------------------------------------------------------------------


class TTSClientTextMessage(BaseModel):
    """Message sent to the TTS server saying we want to turn this text into speech."""

    type: Literal["Text"] = "Text"
    text: str


class TTSClientVoiceMessage(BaseModel):
    type: Literal["Voice"] = "Voice"
    embeddings: list[float]
    shape: list[int]


class TTSClientEosMessage(BaseModel):
    """Message sent to the TTS server saying we are done sending text."""

    type: Literal["Eos"] = "Eos"


TTSClientMessage = Annotated[
    Union[TTSClientTextMessage, TTSClientVoiceMessage, TTSClientEosMessage],
    Field(discriminator="type"),
]
TTSClientMessageAdapter = TypeAdapter(TTSClientMessage)


class _MoshiWireText(BaseModel):
    type: Literal["Text"]
    text: str
    start_s: float
    stop_s: float


class _MoshiWireAudio(BaseModel):
    type: Literal["Audio"]
    pcm: list[float]


class _MoshiWireError(BaseModel):
    type: Literal["Error"]
    message: str


class _MoshiWireReady(BaseModel):
    type: Literal["Ready"]


_MoshiWireMessage = Annotated[
    Union[_MoshiWireText, _MoshiWireAudio, _MoshiWireError, _MoshiWireReady],
    Field(discriminator="type"),
]
_MoshiWireMessageAdapter = TypeAdapter(_MoshiWireMessage)


def _url_escape(value: object) -> str:
    return urllib.parse.quote(str(value), safe="")


# Only release audio AUDIO_BUFFER_SEC ahead of real time. Too low → stuttering;
# too high → text/audio sync drifts because WebRTC adds its own buffering.
AUDIO_BUFFER_SEC = FRAME_TIME_SEC * 4


class MoshiStreamingQuery(BaseModel):
    """Query parameters for the moshi-server `/api/tts_streaming` endpoint."""

    # See moshi-rs/moshi-server/
    seed: int | None = None
    temperature: float | None = None
    top_k: int | None = None
    format: str = "PcmMessagePack"
    voice: str | None = None
    voices: list[str] | None = None
    max_seq_len: int | None = None
    cfg_alpha: float | None = None
    auth_id: str | None = None

    def to_url_params(self) -> str:
        params = self.model_dump()
        return "?" + "&".join(
            f"{key}={_url_escape(value)}"
            for key, value in params.items()
            if value is not None
        )


# ---------------------------------------------------------------------------
# Provider implementation
# ---------------------------------------------------------------------------


class MoshiTTSProvider(BaseTTSProvider):
    """`BaseTTSProvider` implementation for Kyutai's moshi-server.

    Construction is cheap; the actual websocket handshake happens on
    `__aenter__` (or via the legacy `start_up()` shim used by service
    discovery).
    """

    def __init__(
        self,
        tts_instance: str | None = None,
        recorder: Recorder | None = None,
        get_time: Callable[[], float] | None = None,
        voice: str | None = None,
        cfg_alpha: float = 1.5,
        voice_catalog: list[VoiceInfo] | None = None,
        paced: bool = True,
        voice_embedding: Any = None,
    ):
        # TASK-3472: a blended embedding sent before the first Text (an
        # unsaved mix preview); saved mixes resolve theirs in start_up.
        self._voice_embedding = voice_embedding
        # None follows the configured server (TASK-3023: local or remote).
        self._tts_instance = tts_instance
        self._last_server = LOCAL
        self.recorder = recorder
        self.websocket: websockets.ClientConnection | None = None

        self.time_since_first_text_sent = Stopwatch(autostart=False)
        self.waiting_first_audio: bool = True
        # Number of samples received from the TTS server
        self.received_samples = 0
        # Number of samples that we passed on after waiting for the correct time
        self.received_samples_yielded = 0

        self.voice = voice
        self.query = MoshiStreamingQuery(voice=self.voice, cfg_alpha=cfg_alpha)
        self._get_time = get_time
        self._voice_catalog = voice_catalog or []
        # paced=True releases audio in real time (RealtimeQueue) so word
        # timings stay in sync with playback — what live voice calls need.
        # paced=False yields audio as fast as the engine produces it
        # (~3.7x realtime) so the consumer can buffer ahead — what chat
        # streaming voice and previews need.
        self.paced = paced

        self.shutdown_lock = asyncio.Lock()
        self.shutdown_complete = asyncio.Event()

    # ------------------------------------------------------------------
    # Identity / catalog
    # ------------------------------------------------------------------

    @property
    def provider_name(self) -> str:
        return "moshi"

    @property
    def tts_instance(self) -> str:
        """The Moshi server URL last dialled (for status and logs)."""
        return self._tts_instance or self._last_server.url or "(unavailable)"

    async def _server(self) -> MoshiServer:
        """One snapshot per dial or probe: URL and key always come from the
        same read (an explicit instance, else the configured server)."""
        if self._tts_instance:
            return MoshiServer(self._tts_instance, DEFAULT_API_KEY, remote=False)
        self._last_server = await current_moshi_server()
        return self._last_server

    def owns_voice(self, voice_id: str) -> bool:
        """A catalog id, or a curated id whose file the seed already lists.

        TASK-3297: when a curated row shares a seed voice's file, the catalog
        keeps the seed id, so the curated id (often a saved default) would be
        owned by nobody. resolve_engine_voice maps either id to the file.
        """
        if super().owns_voice(voice_id):
            return True
        # TASK-3570: the call picker sends the voice's file path, not its id.
        # Where Pocket is the default provider an unclaimed path went to
        # Pocket, which refused it, so Moshi voices were never spoken.
        if any(
            v.extras.get("path_on_server") == voice_id for v in self.available_voices
        ):
            return True
        try:
            from bawthub.tts.settings import get_store

            curated = get_store().voice("moshi", voice_id)
        except Exception:  # store unreachable: catalog ids only
            return False
        path = curated.config.get("path_on_server") if curated else None
        return isinstance(path, str) and bool(path)

    @property
    def available_voices(self) -> list[VoiceInfo]:
        """Seed catalog plus curated Moshi voices it doesn't know (TASK-1768).

        The curated store (DB) is the source of truth; voices.yaml is seed
        only. A voice added from the admin catalog browser has a server path
        the seed never listed, so it is emitted from its curated row. When
        both carry the same path the seed id holds (saved voice selections
        reference it) but the curated name wins: it is what the admin saved.
        """
        seed = list(self._voice_catalog)
        try:
            from bawthub.tts.settings import get_store

            curated = get_store().voices("moshi")
        except Exception as exc:  # store unreachable: seed catalog only
            logger.warning("Curated Moshi voices unavailable: %r", exc)
            return seed
        # Prefer an enabled label for shared paths, retaining disabled-only
        # names as a fallback and store order within each group.
        curated = sorted(curated, key=lambda voice: not voice.enabled)
        saved_names: dict[str, str] = {}
        for c in curated:
            path = c.config.get("path_on_server")
            if isinstance(path, str) and path and c.name:
                saved_names.setdefault(path, c.name)
        catalog = []
        for v in seed:
            name = saved_names.get(str(v.extras.get("path_on_server") or ""))
            catalog.append(v.model_copy(update={"name": name}) if name else v)
        known = {str(v.extras.get("path_on_server") or v.id) for v in catalog}
        for c in curated:
            path = c.config.get("path_on_server")
            if not isinstance(path, str) or not path or path in known:
                continue
            known.add(path)
            catalog.append(
                VoiceInfo(
                    id=c.voice_id,
                    name=c.name,
                    provider="moshi",
                    extras={"source_type": "file", "path_on_server": path},
                )
            )
        return [self._with_embedding_status(self._with_tags(v)) for v in catalog]

    @staticmethod
    def _with_tags(v: VoiceInfo) -> VoiceInfo:
        """TASK-2988: gender and same-speaker group from the offline scan."""
        from bawthub.tts.moshi_voice_pins import voice_tag_extras

        tags = voice_tag_extras(str(v.extras.get("path_on_server") or ""))
        return v.model_copy(update={"extras": {**v.extras, **tags}}) if tags else v

    @staticmethod
    def _voice_folder() -> str:
        from bawthub.tts.settings import MoshiSettings, get_store

        return get_store().get(MoshiSettings).voice_folder

    def _with_embedding_status(self, v: VoiceInfo) -> VoiceInfo:
        """Mark a voice whose embedding is known missing (TASK-1791)."""
        from bawthub.tts.moshi_embeddings import (
            EmbeddingStatus,
            get_embedding_index,
            missing_reason,
        )

        path = str(v.extras.get("path_on_server") or "")
        if not path:
            return v
        try:
            status = get_embedding_index().cached(self._voice_folder(), path)
        except Exception:  # settings store unreachable: nothing known
            return v
        if status is not EmbeddingStatus.MISSING:
            return v
        return v.model_copy(
            update={"extras": {**v.extras, "unavailable_reason": missing_reason(path)}}
        )

    async def refresh_voice_status(self) -> None:
        paths = [
            str(v.extras.get("path_on_server"))
            for v in self.available_voices
            if v.extras.get("path_on_server")
        ]
        if not paths:
            return
        from bawthub.tts.moshi_embeddings import get_embedding_index

        await get_embedding_index().statuses(self._voice_folder(), paths)

    def set_voice_catalog(self, voices: list[VoiceInfo]) -> None:
        """Allow callers to populate the voice catalog after construction."""
        self._voice_catalog = list(voices)

    async def refresh_catalog(self) -> None:
        """Reload Moshi voices from `voices.yaml`.

        Best-effort: if the file is missing or unparsable, the previous
        catalog is preserved and a debug message is logged. The registry
        calls this during boot, but the file is only read once per session
        (Moshi voices are static — re-reading mostly catches admin edits).
        """
        try:
            from bawthub.tts.voices import VoiceList

            catalog: list[VoiceInfo] = []
            for v in VoiceList().voices:
                if v.good is False:
                    continue
                catalog.append(
                    VoiceInfo(
                        id=v.id,
                        name=v.name,
                        provider="moshi",
                        description=getattr(v.source, "description", None),
                        extras={
                            "source_type": v.source.source_type,
                            "path_on_server": getattr(v.source, "path_on_server", None),
                        },
                    )
                )
            self._voice_catalog = catalog
            logger.info(
                "Moshi catalog: %d voices loaded from voices.yaml", len(catalog)
            )
        except FileNotFoundError:
            logger.debug("voices.yaml not found; keeping existing Moshi catalog")
        except Exception as exc:
            logger.warning("Failed to load voices.yaml: %r", exc)

    # ------------------------------------------------------------------
    # Session factory
    # ------------------------------------------------------------------

    def new_session(
        self,
        *,
        voice: str | None = None,
        recorder: Recorder | None = None,
        get_time: Callable[[], float] | None = None,
        paced: bool = True,
        voice_embedding: Any = None,
        **_unused: Any,
    ) -> "MoshiTTSProvider":
        """Mint a fresh, unconnected MoshiTTSProvider session.

        The new session inherits the TTS server URL and voice catalog from
        the template (this instance) but starts with no websocket and its
        own counters/queues.
        """
        cfg_alpha = self.query.cfg_alpha if self.query.cfg_alpha is not None else 1.5
        return MoshiTTSProvider(
            tts_instance=self._tts_instance,
            recorder=recorder,
            get_time=get_time,
            voice=voice if voice is not None else self.voice,
            cfg_alpha=cfg_alpha,
            voice_catalog=self._voice_catalog,
            paced=paced,
            voice_embedding=voice_embedding,
        )

    # ------------------------------------------------------------------
    # Health
    # ------------------------------------------------------------------

    def describe_status(self) -> ProviderStatus:
        """Moshi is always 'configured' (it's the default provider); health
        depends on whether the moshi-server websocket accepts a probe.
        """
        from bawthub.tts.idle_sleep import get_tts_power

        power = get_tts_power().state
        if power != "awake":
            detail: str | None = f"{power}: idle sleep, wakes on the next use"
        elif self._last_server.error:
            detail = f"the saved Moshi server can't be read ({self._last_server.error})"
        elif self.is_available:
            detail = None
        else:
            detail = "moshi-server websocket not reachable (run `make up` or check the tts pod)"
        return ProviderStatus(
            name=self.provider_name,
            configured=self._last_server.installed,
            healthy=self.is_available,
            voice_count=len(self.available_voices),
            endpoint=self.tts_instance,
            detail=detail,
            extras={
                "power": power,
                "cfg_alpha": float(self.query.cfg_alpha)
                if self.query.cfg_alpha is not None
                else 1.5,
                "voice": self.voice or "<unset>",
            },
        )

    async def _probe_availability(self) -> bool:
        """Cheap reachability check: open the streaming websocket, wait for the
        server's `Ready` frame, then close. Mirrors the real connect path so
        a green probe is a strong signal that synthesis will work.
        """
        from bawthub.tts.idle_sleep import get_tts_power
        from bawthub.voice_sessions import AdmissionDenied, voice_sessions

        # TASK-1678: a sleeping TTS is wakeable, so it stays routable, but a
        # probe never wakes it and never opens a socket to a stopped server.
        if get_tts_power().state != "awake":
            return True
        server = await self._server()
        if server.error:
            return False
        url = server.url + TEXT_TO_SPEECH_PATH + self.query.to_url_params()
        try:
            # Probes also open Moshi sockets; account for them in park() and
            # never let an availability refresh bypass closed admission. Not
            # real use: a probe doesn't keep TTS awake.
            work_id = voice_sessions.begin_gpu_work(probe=True)
        except AdmissionDenied:
            return False
        try:
            async with asyncio.timeout(2.0):
                ws = await websockets.connect(url, additional_headers=server.headers)
                try:
                    for _ in range(10):
                        message_bytes = await ws.recv(decode=False)
                        message_dict = msgpack.unpackb(message_bytes)
                        message = _MoshiWireMessageAdapter.validate_python(message_dict)
                        if isinstance(message, _MoshiWireReady):
                            return True
                        if isinstance(message, _MoshiWireError):
                            # TASK-3373: an Error frame ("no free channels")
                            # means the server is up but busy. Real use waits
                            # for a slot, so busy must not mark voice down.
                            logger.debug(
                                "Moshi probe: server busy (%s)", message.message
                            )
                            return True
                    return False
                finally:
                    await ws.close()
        except (TimeoutError, OSError, websockets.WebSocketException) as exc:
            logger.debug("Moshi probe failed for %s: %r", self.tts_instance, exc)
            return False
        except Exception as exc:  # pragma: no cover - defensive
            logger.warning(
                "Unexpected error probing Moshi at %s: %r", self.tts_instance, exc
            )
            return False
        finally:
            voice_sessions.end_gpu_work(work_id)

    # ------------------------------------------------------------------
    # Lifecycle
    # ------------------------------------------------------------------

    async def _connect(self) -> None:
        await self.start_up()

    async def _disconnect(self) -> None:
        await self.shutdown()

    def state(self) -> WebsocketState:
        if not self.websocket:
            return "not_created"
        d: dict[websockets.protocol.State, WebsocketState] = {
            websockets.protocol.State.CONNECTING: "connecting",
            websockets.protocol.State.OPEN: "connected",
            websockets.protocol.State.CLOSING: "closing",
            websockets.protocol.State.CLOSED: "closed",
        }
        return d[self.websocket.state]

    async def _mix_embedding(self) -> Any:
        """TASK-3472: the blended embedding for a mix voice, else None."""
        if self._voice_embedding is not None:
            return self._voice_embedding
        from bawthub.tts import moshi_mix

        if not moshi_mix.is_mix_path(self.voice):
            return None
        try:
            return await asyncio.to_thread(
                moshi_mix.embedding_for_path, str(self.voice)
            )
        except Exception as exc:
            logger.warning("Mixed voice %r unavailable: %r", self.voice, exc)
            raise MissingServiceAtCapacity("tts") from exc

    async def start_up(self) -> None:
        """Open the streaming websocket and wait for `Ready`.

        Kept under this name (rather than only `_connect`) because BawtHub's
        `service_discovery.find_instance()` introspects this method.
        """
        from bawthub.voice_sessions import voice_sessions

        # Claim before the first await: chat, preview, and service discovery
        # cannot race a park and open a new Moshi connection afterward.
        self._gpu_work_id = voice_sessions.begin_gpu_work()
        try:
            # TASK-1678: real use wakes a sleeping TTS and waits for Moshi's
            # own listener. The open work above keeps it from sleeping again.
            from bawthub.tts.idle_sleep import TtsAsleep, get_tts_power

            try:
                await get_tts_power().ensure_awake()
            except TtsAsleep as exc:
                logger.warning("Moshi TTS unavailable: %s", exc)
                raise MissingServiceAtCapacity("tts") from exc
            server = await self._server()
            if server.error:
                logger.warning("Moshi server unavailable: %s", server.error)
                raise MissingServiceAtCapacity("tts")
            embedding = await self._mix_embedding()
            if embedding is not None:
                self.query.voice = embedding.carrier_path
            url = server.url + TEXT_TO_SPEECH_PATH + self.query.to_url_params()
            logger.info(f"Connecting to TTS: {url}")
            self.websocket = await websockets.connect(
                url, additional_headers=server.headers
            )
            logger.debug("Connected to TTS")

            for _ in range(10):
                # Race condition in moshi-server: occasionally we get packets
                # from a previous TTS client. Skim past until we see Ready.
                message_bytes = await self.websocket.recv(decode=False)
                message_dict = msgpack.unpackb(message_bytes)
                message = _MoshiWireMessageAdapter.validate_python(message_dict)
                if isinstance(message, _MoshiWireReady):
                    self._last_known_available = True
                    if embedding is not None:
                        await self.websocket.send(
                            msgpack.packb(embedding.wire_message())
                        )
                    return
                elif isinstance(message, _MoshiWireError):
                    raise MissingServiceAtCapacity("tts")
                else:
                    logger.warning(
                        "Received unexpected message type from %s, %s",
                        self.tts_instance,
                        message.type,
                    )
            raise AssertionError("moshi-server did not emit Ready within 10 frames.")
        except BaseException:
            try:
                if self.websocket is not None:
                    await self.websocket.close()
                    self.websocket = None
            finally:
                voice_sessions.end_gpu_work(self._gpu_work_id)
                self._gpu_work_id = None
            raise

    async def shutdown(self) -> None:
        async with self.shutdown_lock:
            if self.shutdown_complete.is_set():
                return

            # Set before closing so __aiter__ knows we're closing intentionally
            self.shutdown_complete.set()

            try:
                if self.websocket:
                    await self.websocket.close()
                    self.websocket = None
            finally:
                from bawthub.voice_sessions import voice_sessions

                work_id = getattr(self, "_gpu_work_id", None)
                if work_id is not None:
                    voice_sessions.end_gpu_work(work_id)
                    self._gpu_work_id = None

            logger.info("MoshiTTSProvider shutdown() finished")

    # ------------------------------------------------------------------
    # Text input
    # ------------------------------------------------------------------

    async def send(self, text: str) -> None:
        """Send a text fragment for synthesis. Empty/whitespace is a no-op."""
        await self._send_message(text)

    async def send_eos(self) -> None:
        await self._send_message(TTSClientEosMessage())

    async def _send_message(self, message: str | TTSClientMessage) -> None:
        if isinstance(message, str):
            message = TTSClientTextMessage(type="Text", text=self.prepare_text(message))

        if self.shutdown_lock.locked():
            logger.warning("Can't send - TTS shutting down")
            return
        if not self.websocket:
            logger.warning("Can't send - TTS websocket not connected")
            return

        if isinstance(message, TTSClientTextMessage):
            if message.text == "":
                return  # Don't send empty text frames
            self.time_since_first_text_sent.start_if_not_started()

        await self.websocket.send(msgpack.packb(message.model_dump()))

    # ------------------------------------------------------------------
    # Output
    # ------------------------------------------------------------------

    async def __aiter__(self) -> AsyncIterator[TTSMessage]:
        if self.websocket is None:
            raise RuntimeError("TTS websocket not connected")

        # Internal buffer holding wire messages timestamped in audio time.
        # We translate each wire message into a provider-agnostic TTSMessage
        # at the point of yielding.
        output_queue: RealtimeQueue[_MoshiWireMessage] = RealtimeQueue(
            get_time=self._get_time
        )

        try:
            while True:
                # Release due audio on time even when moshi-server goes quiet
                # mid-reply. Waiting only on the socket left due audio stuck
                # until the next frame arrived: the call reply stalled for
                # ~3 s after its first few words (TASK-2949).
                wait = output_queue.seconds_until_next()
                try:
                    message_bytes = await asyncio.wait_for(
                        self.websocket.recv(), timeout=wait
                    )
                except TimeoutError:
                    for _, queued in output_queue.get_nowait():
                        yield self._translate(queued)
                    continue
                message_dict = msgpack.unpackb(cast(Any, message_bytes))
                message = _MoshiWireMessageAdapter.validate_python(message_dict)

                if isinstance(message, _MoshiWireAudio):
                    if (
                        self.waiting_first_audio
                        and self.time_since_first_text_sent.started
                    ):
                        self.waiting_first_audio = False
                        ttft = self.time_since_first_text_sent.time()
                        logger.info("Time to first token is %.1f ms", ttft * 1000)
                    if self.paced:
                        output_queue.start_if_not_started()
                        output_queue.put(
                            message,
                            self.received_samples / SAMPLE_RATE - AUDIO_BUFFER_SEC,
                        )
                    self.received_samples += len(message.pcm)

                    if self.recorder is not None:
                        await self.recorder.add_event(
                            "server",
                            ora.BawtHubResponseAudioDeltaReady(
                                number_of_samples=len(message.pcm)
                            ),
                        )

                    if not self.paced:
                        yield self._translate(message)
                        continue

                elif isinstance(message, _MoshiWireText):
                    if message == _MoshiWireText(
                        type="Text", text="", start_s=0, stop_s=0
                    ):
                        # moshi-server always emits this sentinel; ignore.
                        continue

                    if not self.paced:
                        # Unpaced: word timings flow immediately too — the
                        # consumer aligns them with audio itself if it cares.
                        yield self._translate(message)
                        continue

                    # Audio is delayed by a couple of seconds, so the text
                    # timestamps are "from the future". We re-emit them at the
                    # real wall-time they should appear at, gated by the
                    # RealtimeQueue.
                    output_queue.put(message, message.start_s)

                elif isinstance(message, _MoshiWireError):
                    logger.error("Moshi TTS error frame: %s", message.message)
                    raise TTSProviderError("Moshi speech synthesis failed.")

                for _, queued in output_queue.get_nowait():
                    yield self._translate(queued)

        except websockets.ConnectionClosedOK:
            pass
        except websockets.ConnectionClosedError:
            if self.shutdown_complete.is_set():
                # Closed intentionally in shutdown(); not an error.
                pass
            else:
                raise

        # Drain anything queued — we release messages in real time, so on
        # connection close there can still be buffered tail audio/words.
        async for _, queued in output_queue:
            if self.shutdown_complete.is_set():
                break
            yield self._translate(queued)

        logger.debug("MoshiTTSProvider __aiter__() finished")
        await self.shutdown()

    def _translate(self, wire: _MoshiWireMessage) -> TTSMessage:
        """Convert a Moshi wire message into a provider-agnostic TTSMessage,
        bumping the yielded-sample counter as audio leaves the queue.
        """
        if isinstance(wire, _MoshiWireAudio):
            self.received_samples_yielded += len(wire.pcm)
            return TTSAudioChunk(pcm=wire.pcm, sample_rate=SAMPLE_RATE)
        if isinstance(wire, _MoshiWireText):
            return TTSWordTiming(
                text=wire.text, start_s=wire.start_s, stop_s=wire.stop_s
            )
        # Error / Ready should never reach this path — they're handled in the
        # main loop. Fall through with a defensive raise to surface bugs early.
        raise RuntimeError(f"Unexpected Moshi wire message in queue: {wire!r}")


__all__ = [
    "MoshiStreamingQuery",
    "MoshiTTSProvider",
    "TTSClientEosMessage",
    "TTSClientMessage",
    "TTSClientTextMessage",
    "TTSClientVoiceMessage",
]
