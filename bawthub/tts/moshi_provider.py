"""Moshi TTS provider.

Wraps Kyutai's `moshi-server` websocket protocol behind the provider-agnostic
`BaseTTSProvider` interface. The on-the-wire protocol (msgpack over websockets)
is identical to what BawtHub used before the registry refactor; only the
external surface has changed.
"""

from __future__ import annotations

import asyncio
import collections
import math
import re
import urllib.parse
from logging import getLogger
from typing import Annotated, Any, AsyncIterator, Callable, Literal, Union, cast

import msgpack
import websockets
from pydantic import BaseModel, Field, TypeAdapter

from bawthub.constants import (
    SAMPLE_RATE,
    TEXT_TO_SPEECH_PATH,
)
from bawthub.engine_watch import TTS_STUCK, tts_watch
from bawthub.exceptions import MissingServiceAtCapacity, MissingServiceUnavailable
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
from bawthub.tts.realtime_queue import DEFAULT_LEAD_S, RealtimeQueue
from bawthub.tts.voice_speed import SpeedStretcher, default_speed, saved_speed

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


# TASK-3834: in one long session the model drifts, with any voice, into a
# 6-13 Hz hum that can grow until the server clips everything into loud noise.
# A fresh session starts clean, so long text is spoken as several sessions:
# the next sentence starts a new one once this many characters (about 8 s of
# speech) were sent, and text without sentence ends breaks between words.
SESSION_MIN_CHARS = 120
SESSION_MAX_CHARS = 300
_SENTENCE_END = re.compile(r"[.!?…][\"')\]”’*_`]*\s+|\n+")
# The next session waits for a free stream as long as it takes (another reply
# may hold the one just released), so a reply is never cut off midway; only a
# server that can't be used ends it, after this long. It retries often: its
# listener is hearing a pause.
_NEXT_SESSION_WAIT_S = 20.0
# Moshi answers a new stream in milliseconds (Ready, or an error when full). One
# that answers nothing must not hold up the replies in line behind it.
_READY_TIMEOUT_S = 5.0
_CLOSE_TIMEOUT_S = 2.0
_NEXT_SESSION_RETRY_S = 0.1
# Moshi's decoder starts every session with a jump to about 0.01, heard as a
# click. The first word comes well after this, so easing in loses no speech.
_SESSION_FADE_SAMPLES = SAMPLE_RATE // 50  # 20 ms


def session_break(tail: str, used: int, text: str) -> int | None:
    """Where in ``text`` a new session starts, or None to keep this one.

    ``used`` counts the characters already in the session and ``tail`` is the
    end of them, so a sentence end split across two sends is still found.
    """
    joined = tail + text
    for match in _SENTENCE_END.finditer(joined):
        at = match.end() - len(tail)
        if used + at > SESSION_MAX_CHARS:
            break
        if 0 <= at < len(text) and used + at >= SESSION_MIN_CHARS:
            return at
    if used + len(text) <= SESSION_MAX_CHARS:
        return None
    spaces = [
        m.end() - len(tail)
        for m in re.finditer(r"\s+", joined)
        if 0 <= m.end() - len(tail) < len(text) and used + m.end() - len(tail) > 0
    ]
    within = [at for at in spaces if used + at <= SESSION_MAX_CHARS]
    if within:
        return within[-1]
    return spaces[0] if spaces else None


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
        get_time: Callable[[], float] | None = None,
        voice: str | None = None,
        cfg_alpha: float = 1.5,
        voice_catalog: list[VoiceInfo] | None = None,
        paced: bool = True,
        lead_s: float = DEFAULT_LEAD_S,
        voice_embedding: Any = None,
        speed: float | None = None,
    ):
        # TASK-3472: a blended embedding sent before the first Text (an
        # unsaved mix preview); saved mixes resolve theirs in start_up.
        self._voice_embedding = voice_embedding
        # TASK-3838: playback speed. None takes the voice's saved one in
        # start_up; an unsaved mix has none, so it plays at the site's.
        self._speed = (
            default_speed() if speed is None and voice_embedding is not None else speed
        )
        self._stretcher: SpeedStretcher | None = None
        # None follows the configured server (TASK-3023: local or remote).
        self._tts_instance = tts_instance
        self._last_server = LOCAL
        self.websocket: websockets.ClientConnection | None = None

        self.time_since_first_text_sent = Stopwatch(autostart=False)
        self.waiting_first_audio: bool = True
        # Samples received from the TTS server, counted at playback speed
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
        self._lead_s = lead_s

        # TASK-3834: characters sent in the session taking text now and their
        # last few; sessions still waiting for the one before them to finish.
        self._session_chars = 0
        self._session_tail = ""
        self._next_sessions: collections.deque[list[bytes]] = collections.deque()
        self._send_lock = asyncio.Lock()
        # Audio time at which the session now being received started.
        self._session_start_s = 0.0
        # How much of it was eased in, and the level to ease in from: where
        # the session before it stopped.
        self._faded_samples = 0
        self._fade_from = 0.0
        self._last_sample = 0.0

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

    connection_needed = "a Moshi voice server"

    def owns_voice(self, voice_id: str) -> bool:
        """A catalog id, or a curated id whose file the seed already lists.

        TASK-3297: when a curated row shares a seed voice's file, the catalog
        keeps the seed id, so the curated id (often a saved default) would be
        owned by nobody. resolve_voice maps either id to the file.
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

    def resolve_voice(self, voice_id: str) -> str:
        """The voice's file path (``vctk/p233_023.wav``), which is what
        moshi-server expects.

        The admin catalog is the source of truth (it can carry voices beyond
        voices.yaml); the seed catalog is the fallback.
        """
        from bawthub.tts.settings import get_store

        curated = get_store().voice("moshi", voice_id)
        path = curated.config.get("path_on_server") if curated else None
        if path:
            return path
        for info in self.available_voices:
            if info.id == voice_id:
                path = info.extras.get("path_on_server")
                if isinstance(path, str) and path:
                    return path
                break
        # Unknown id: assume the caller already passed a file path (the voice
        # pickers send one).
        return voice_id

    async def voice_problem(self, engine_voice: str) -> str | None:
        """A voice with no embedding can't be spoken (TASK-1791).

        moshi-server would otherwise speak its default voice without a word.
        An unanswerable check (HF unreachable) proceeds with a warning: the
        voice may well be fine, and refusing every Moshi voice during an HF
        outage would be worse than the case this guards.
        """
        from bawthub.tts.moshi_embeddings import (
            SYNTHESIS_CHECK_WAIT_SEC,
            EmbeddingStatus,
            get_embedding_index,
            missing_reason,
        )

        status = await get_embedding_index().status(
            self._voice_folder(), engine_voice, wait=SYNTHESIS_CHECK_WAIT_SEC
        )
        if status is EmbeddingStatus.MISSING:
            return missing_reason(engine_voice)
        if status is EmbeddingStatus.UNKNOWN:
            logger.warning(
                "Could not verify a Moshi embedding for %s; synthesizing anyway",
                engine_voice,
            )
        return None

    @property
    def available_voices(self) -> list[VoiceInfo]:
        """Seed catalog plus curated Moshi voices it doesn't know (TASK-1768).

        The curated store (DB) is the source of truth; voices.yaml is seed
        only. A voice added from the admin catalog browser has a server path
        the seed never listed, so it is emitted from its curated row. When
        both carry the same path the seed id holds (saved voice selections
        reference it) but the curated name wins: it is what the admin saved.
        """
        from bawthub.tts.house_voices import HOUSE_GENDERS
        from bawthub.tts.moshi_voice_pins import mix_gender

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
        saved_genders: dict[str, str] = {}
        for c in curated:
            path = c.config.get("path_on_server")
            if isinstance(path, str) and path and c.name:
                saved_names.setdefault(path, c.name)
            if path and (gender := c.config.get("gender")):
                saved_genders.setdefault(path, gender)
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
            extras: dict[str, Any] = {"source_type": "file", "path_on_server": path}
            if mix := c.config.get("mix"):
                gender = mix_gender(s["path"] for s in mix) or HOUSE_GENDERS.get(
                    c.voice_id
                )
                if gender:
                    extras["gender"] = gender
            catalog.append(
                VoiceInfo(id=c.voice_id, name=c.name, provider="moshi", extras=extras)
            )
        return [
            self._with_embedding_status(self._with_tags(v, saved_genders))
            for v in catalog
        ]

    @staticmethod
    def _with_tags(v: VoiceInfo, saved_genders: dict[str, str]) -> VoiceInfo:
        """TASK-2988: gender and same-speaker group from the offline scan, under
        the gender whoever saved the voice gave it."""
        from bawthub.tts.moshi_voice_pins import voice_tag_extras

        path = str(v.extras.get("path_on_server") or "")
        tags = voice_tag_extras(path)
        if gender := saved_genders.get(path):
            tags["gender"] = gender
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
        get_time: Callable[[], float] | None = None,
        paced: bool = True,
        lead_s: float = DEFAULT_LEAD_S,
        voice_embedding: Any = None,
        speed: float | None = None,
        speech_rate: float | None = None,
        **_unused: Any,
    ) -> "MoshiTTSProvider":
        """Mint a fresh, unconnected MoshiTTSProvider session.

        ``speed`` is an unsaved voice's (a preview); ``speech_rate`` is the
        speaking bot's own (TASK-4523). Without either the voice's saved
        speed counts.

        The new session inherits the TTS server URL and voice catalog from
        the template (this instance) but starts with no websocket and its
        own counters/queues.
        """
        cfg_alpha = self.query.cfg_alpha if self.query.cfg_alpha is not None else 1.5
        return MoshiTTSProvider(
            tts_instance=self._tts_instance,
            get_time=get_time,
            voice=voice if voice is not None else self.voice,
            cfg_alpha=cfg_alpha,
            voice_catalog=self._voice_catalog,
            paced=paced,
            lead_s=lead_s,
            voice_embedding=voice_embedding,
            speed=speed if speed is not None else speech_rate,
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
        elif tts_watch.stuck:
            detail = TTS_STUCK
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
        # TASK-4894: a lost graphics card leaves the socket answering ("no free
        # channels" below reads as busy) while nothing is ever spoken.
        if tts_watch.stuck:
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
            raise MissingServiceUnavailable("tts") from exc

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
                raise MissingServiceUnavailable("tts") from exc
            if self._speed is None:
                self._speed = await asyncio.to_thread(saved_speed, self.voice)
            self._voice_embedding = await self._mix_embedding()
            self.websocket = await self._dial()
        except BaseException:
            try:
                if self.websocket is not None:
                    await self.websocket.close()
                    self.websocket = None
            finally:
                voice_sessions.end_gpu_work(self._gpu_work_id)
                self._gpu_work_id = None
            raise

    async def _dial(self) -> websockets.ClientConnection:
        """Open one streaming session and wait for its `Ready`."""
        server = await self._server()
        if server.error:
            logger.warning("Moshi server unavailable: %s", server.error)
            raise MissingServiceUnavailable("tts")
        embedding = self._voice_embedding
        if embedding is not None:
            self.query.voice = embedding.carrier_path
        url = server.url + TEXT_TO_SPEECH_PATH + self.query.to_url_params()
        logger.info(f"Connecting to TTS: {url}")
        try:
            websocket = await websockets.connect(
                url,
                additional_headers=server.headers,
                close_timeout=_CLOSE_TIMEOUT_S,
                # TASK-4568: a reply's next stretch waits unread while the one
                # before it is spoken. With a queue limit the library then
                # stops reading, misses the server's pongs and drops the
                # connection after 40 s. SESSION_MAX_CHARS bounds the audio.
                max_queue=None,
            )
        except (OSError, websockets.WebSocketException) as exc:
            logger.warning("Moshi server did not accept a stream: %r", exc)
            raise MissingServiceUnavailable("tts") from exc
        deadline = asyncio.get_running_loop().time() + _READY_TIMEOUT_S
        try:
            logger.debug("Connected to TTS")
            for _ in range(10):
                # Race condition in moshi-server: occasionally we get packets
                # from a previous TTS client. Skim past until we see Ready.
                try:
                    async with asyncio.timeout_at(deadline):
                        message_bytes = await websocket.recv(decode=False)
                except (TimeoutError, websockets.ConnectionClosed) as exc:
                    logger.warning("Moshi server gave no Ready: %r", exc)
                    raise MissingServiceUnavailable("tts") from exc
                message_dict = msgpack.unpackb(message_bytes)
                message = _MoshiWireMessageAdapter.validate_python(message_dict)
                if isinstance(message, _MoshiWireReady):
                    self._last_known_available = True
                    if embedding is not None:
                        await websocket.send(msgpack.packb(embedding.wire_message()))
                    return websocket
                elif isinstance(message, _MoshiWireError):
                    if "no free channels" in message.message.lower():
                        raise MissingServiceAtCapacity("tts")
                    logger.warning("Moshi refused a stream: %s", message.message)
                    raise MissingServiceUnavailable("tts")
                else:
                    logger.warning(
                        "Received unexpected message type from %s, %s",
                        self.tts_instance,
                        message.type,
                    )
            raise AssertionError("moshi-server did not emit Ready within 10 frames.")
        except BaseException:
            await websocket.close()
            raise

    async def _start_next_session(self) -> None:
        """Dial the next session of this text and send what waits for it."""
        loop = asyncio.get_running_loop()
        down_since: float | None = None
        while True:
            try:
                websocket = await self._dial()
                break
            except MissingServiceAtCapacity as exc:
                if not isinstance(exc, MissingServiceUnavailable):
                    down_since = None
                elif down_since is None:
                    down_since = loop.time()
                elif loop.time() - down_since >= _NEXT_SESSION_WAIT_S:
                    raise
                await asyncio.sleep(_NEXT_SESSION_RETRY_S)
                if self.shutdown_complete.is_set():
                    return
        async with self._send_lock:
            if self.shutdown_complete.is_set():
                await websocket.close()
                return
            self.websocket = websocket
            self._session_start_s = self.received_samples / SAMPLE_RATE
            self._faded_samples = 0
            self._fade_from = self._last_sample
            for payload in self._next_sessions.popleft():
                await websocket.send(payload)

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
        """Send a text fragment for synthesis. Empty/whitespace is a no-op.

        Long text continues in a new session (TASK-3834).
        """
        async with self._send_lock:
            while text:
                at = session_break(self._session_tail, self._session_chars, text)
                part = text if at is None else text[:at]
                await self._send_message(part)
                self._session_chars += len(part)
                self._session_tail = (self._session_tail + part)[-16:]
                if at is None:
                    return
                text = text[at:]
                if not text.strip():
                    return  # nothing to say in a new session yet
                await self._send_message(TTSClientEosMessage())
                self._next_sessions.append([])
                self._session_chars = 0
                self._session_tail = ""

    async def send_eos(self) -> None:
        async with self._send_lock:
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

        payload = msgpack.packb(message.model_dump())
        if self._next_sessions:
            self._next_sessions[-1].append(payload)
        else:
            await self.websocket.send(payload)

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
            get_time=self._get_time, lead_s=self._lead_s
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
                except websockets.ConnectionClosedOK:
                    tail = await self._finish_stretch(output_queue)
                    if tail is not None:
                        yield self._translate(tail)
                    if not self._next_sessions or self.shutdown_complete.is_set():
                        break
                    # TASK-3834: the text goes on in a new session; keep
                    # releasing this one's audio while it opens.
                    opening = asyncio.create_task(self._start_next_session())
                    try:
                        while not opening.done():
                            await asyncio.wait(
                                {opening}, timeout=output_queue.seconds_until_next()
                            )
                            for _, queued in output_queue.get_nowait():
                                yield self._translate(queued)
                        await opening
                    finally:
                        opening.cancel()
                    if self.shutdown_complete.is_set():
                        break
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
                    pcm = message.pcm
                    if self.speed != 1.0:
                        if self._stretcher is None:
                            self._stretcher = SpeedStretcher(self.speed, SAMPLE_RATE)
                        pcm = self._stretcher.push(pcm)
                    ready = await self._take_audio(pcm, output_queue)
                    if ready is not None:
                        yield self._translate(ready)
                    if not self.paced:
                        continue

                elif isinstance(message, _MoshiWireText):
                    if message == _MoshiWireText(
                        type="Text", text="", start_s=0, stop_s=0
                    ):
                        # moshi-server always emits this sentinel; ignore.
                        continue
                    # Times count from the session's start, at Moshi's own
                    # speed; the listener's clock runs across sessions.
                    message.start_s = (
                        self._session_start_s + message.start_s / self.speed
                    )
                    message.stop_s = self._session_start_s + message.stop_s / self.speed

                    if not self.paced:
                        # Unpaced: word timings flow immediately too — the
                        # consumer aligns them with audio itself if it cares.
                        yield self._translate(message)
                        continue

                    # Audio is delayed by a couple of seconds, so the text
                    # timestamps are "from the future". Release each word with
                    # its own audio, equally far ahead of real time, so a
                    # network stall can't part them (TASK-3870); the page
                    # shows it when that audio plays.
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

    @property
    def speed(self) -> float:
        return self._speed or 1.0

    async def _take_audio(
        self, pcm: list[float], queue: RealtimeQueue[_MoshiWireMessage]
    ) -> _MoshiWireAudio | None:
        """Count audio at its playback speed (TASK-3838), then queue it for its
        time (paced) or return it to be yielded now."""
        if not pcm:
            return None
        pcm = self._ease_in(pcm)
        message = _MoshiWireAudio(type="Audio", pcm=pcm)
        if self.paced:
            queue.start_if_not_started()
            queue.put(message, self.received_samples / SAMPLE_RATE)
        self.received_samples += len(pcm)
        return None if self.paced else message

    def _ease_in(self, pcm: list[float]) -> list[float]:
        """Start a session without a click, from where the last one stopped."""
        done = self._faded_samples
        if done < _SESSION_FADE_SAMPLES:
            pcm = list(pcm)
            count = min(len(pcm), _SESSION_FADE_SAMPLES - done)
            for i in range(count):
                gain = 0.5 - 0.5 * math.cos(
                    math.pi * (done + i) / _SESSION_FADE_SAMPLES
                )
                pcm[i] = pcm[i] * gain + self._fade_from * (1.0 - gain)
            self._faded_samples += count
        self._last_sample = pcm[-1]
        return pcm

    async def _finish_stretch(
        self, queue: RealtimeQueue[_MoshiWireMessage]
    ) -> _MoshiWireAudio | None:
        """The end of a session's audio, still held by the stretcher."""
        stretcher, self._stretcher = self._stretcher, None
        if stretcher is None or self.shutdown_complete.is_set():
            return None
        return await self._take_audio(stretcher.finish(), queue)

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
