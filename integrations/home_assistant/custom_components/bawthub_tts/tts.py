"""BawtHub websocket-backed TTS engine for Home Assistant."""

from __future__ import annotations

import asyncio
import json
import logging
import time
from collections.abc import AsyncGenerator
from urllib.parse import parse_qsl, urlencode, urlparse, urlunparse
from urllib.request import Request, urlopen

import voluptuous as vol
import websockets
from homeassistant.components import tts
from homeassistant.components.tts.entity import TTSAudioRequest, TTSAudioResponse
from homeassistant.components.tts.models import Voice
from homeassistant.core import HomeAssistant, callback
from homeassistant.exceptions import HomeAssistantError
from homeassistant.helpers.typing import ConfigType, DiscoveryInfoType
from websockets.exceptions import ConnectionClosedError, ConnectionClosedOK

_LOGGER = logging.getLogger(__name__)

CONF_URL = "url"
CONF_VOICE = "voice"
CONF_CFG_ALPHA = "cfg_alpha"
CONF_VOICES_URL = "voices_url"
# Optional shared secret for a direct LAN path to a voice backend that
# requires BawtHub's proxy token (TASK-2235); keep it in secrets.yaml.
CONF_PROXY_TOKEN = "proxy_token"
PROXY_TOKEN_HEADER = "x-bawthub-voice-proxy-token"
DEFAULT_LANG = "en-US"
DEFAULT_URL = "ws://localhost/api/v1/tts/stream"
DEFAULT_VOICE = "nova"
DEFAULT_CFG_ALPHA = "1.5"
VOICE_CACHE_TTL_S = 120
# The first audio can wait out a Moshi TTS wake when the voice has no Pocket
# stand-in; after that, a long gap means the stream is over or stuck. The
# backend gives a whole utterance 180 s (UTTERANCE_TIMEOUT_S in
# bawthub/tts/stream_route.py); this adds transport headroom so the backend,
# not HA, decides when a wake has failed.
FIRST_AUDIO_TIMEOUT_S = 190
RECV_TIMEOUT_S = 15
# The voice backend's Moshi-compatible stream (wakes a sleeping Moshi TTS).
BACKEND_STREAM_PATH = "/v1/tts/stream"
API_HEADERS = {"kyutai-api-key": "public_token"}
VOICE_ALIASES = {
    # Friendly aliases for Home Assistant pipeline voice names.
    "nova": "vctk/p303_023.wav",
    "mira": "vctk/p233_023.wav",
    "proto": "vctk/p239_023.wav",
    # Keep backward compatibility with earlier config value.
    "af_heart": "vctk/p233_023.wav",
    "vctk-p233": "vctk/p233_023.wav",
    "vctk-p233-mira": "vctk/p233_023.wav",
    "vctk-p303": "vctk/p303_023.wav",
    "vctk-p239": "vctk/p239_023.wav",
    "vctk-p333": "vctk/p333_023.wav",
}

PLATFORM_SCHEMA = tts.PLATFORM_SCHEMA.extend(
    {
        vol.Optional(tts.CONF_LANG, default=DEFAULT_LANG): vol.Coerce(str),
        vol.Optional(CONF_URL, default=DEFAULT_URL): vol.Coerce(str),
        vol.Optional(CONF_VOICE, default=DEFAULT_VOICE): vol.Coerce(str),
        vol.Optional(CONF_CFG_ALPHA, default=DEFAULT_CFG_ALPHA): vol.Coerce(str),
        vol.Optional(CONF_VOICES_URL): vol.Coerce(str),
        vol.Optional(CONF_PROXY_TOKEN): vol.Coerce(str),
    }
)


async def async_get_engine(
    hass: HomeAssistant,
    config: ConfigType,
    discovery_info: DiscoveryInfoType | None = None,
) -> "BawtHubStreamingEngine":
    """Set up BawtHub TTS engine from YAML config."""
    voices_url = config.get(CONF_VOICES_URL) or _derive_voices_url(config[CONF_URL])
    engine = BawtHubStreamingEngine(
        hass=hass,
        lang=config[tts.CONF_LANG],
        url=config[CONF_URL],
        voice=config[CONF_VOICE],
        cfg_alpha=config[CONF_CFG_ALPHA],
        voices_url=voices_url,
        proxy_token=config.get(CONF_PROXY_TOKEN),
    )

    # Prime cache in background so voice picker can populate quickly.
    hass.async_create_task(engine.async_refresh_voice_cache(force=True))
    return engine


class BawtHubStreamingEngine:
    """TTS engine that uses websocket output chunks directly."""

    has_entity = False

    def __init__(
        self,
        hass: HomeAssistant,
        lang: str,
        url: str,
        voice: str,
        cfg_alpha: str,
        voices_url: str,
        proxy_token: str | None = None,
    ) -> None:
        self.hass = hass
        self.name = "BawtHub TTS"
        self._lang = lang
        self._url = url
        self._voice = voice
        self._cfg_alpha = cfg_alpha
        self._voices_url = voices_url
        self._headers = dict(API_HEADERS)
        if proxy_token and proxy_token.strip():
            self._headers[PROXY_TOKEN_HEADER] = proxy_token.strip()

        self._voice_path_by_id: dict[str, str] = dict(VOICE_ALIASES)
        self._catalog_ids: set[str] = set()
        self._voice_options: list[Voice] = _alias_voice_options()
        self._voice_cache_until = 0.0
        # Voice IDs already looked up once since the last refresh and absent
        # from the catalog (e.g. Pocket voices); don't refetch for each request.
        self._missing_voice_ids: set[str] = set()
        self._refresh_task: asyncio.Task[None] | None = None

    @property
    def default_language(self) -> str:
        return self._lang

    @property
    def supported_languages(self) -> list[str]:
        return ["en", "en-US"]

    @property
    def supported_options(self) -> list[str]:
        return [CONF_VOICE, CONF_CFG_ALPHA]

    @property
    def default_options(self) -> dict[str, str]:
        return {CONF_VOICE: self._voice, CONF_CFG_ALPHA: self._cfg_alpha}

    @callback
    def async_get_supported_voices(self, language: str) -> list[Voice] | None:
        """Return dynamic voices fetched from bawthub /v1/tts/voices."""
        if language not in self.supported_languages:
            return None

        now = time.monotonic()
        if (self._refresh_task is None or self._refresh_task.done()) and (
            now >= self._voice_cache_until
        ):
            self._refresh_task = self.hass.async_create_task(
                self.async_refresh_voice_cache(force=True)
            )

        return self._voice_options

    def async_supports_streaming_input(self) -> bool:
        """Allow HA to use streaming code paths for this engine."""
        return True

    async def internal_async_stream_tts_audio(
        self, request: TTSAudioRequest
    ) -> TTSAudioResponse:
        """Compatibility hook used by HA TTS manager."""
        return await self.async_stream_tts_audio(request)

    async def async_stream_tts_audio(
        self, request: TTSAudioRequest
    ) -> TTSAudioResponse:
        """Generate speech from websocket and yield chunks as they arrive."""
        opts = request.options or {}
        selected_voice = str(opts.get(CONF_VOICE, self._voice))
        if time.monotonic() >= self._voice_cache_until or (
            selected_voice not in self._voice_path_by_id
            and selected_voice not in self._missing_voice_ids
        ):
            await self.async_refresh_voice_cache(force=True)
            if selected_voice not in self._voice_path_by_id:
                self._missing_voice_ids.add(selected_voice)
        voice = self._resolve_voice_selection(selected_voice)
        cfg_alpha = str(opts.get(CONF_CFG_ALPHA, self._cfg_alpha))
        ws_url = _build_ws_url(self._url, voice, cfg_alpha)

        async def data_gen() -> AsyncGenerator[bytes]:
            got_audio = False
            _LOGGER.debug("Connecting to BawtHub TTS: %s", ws_url)

            try:
                async with websockets.connect(
                    ws_url,
                    additional_headers=self._headers,
                    open_timeout=10,
                    close_timeout=2,
                    max_size=None,
                ) as ws:
                    async for text_chunk in request.message_gen:
                        if not text_chunk:
                            continue
                        for word in text_chunk.split():
                            await ws.send(word)

                    # End-of-stream marker expected by bawthub websocket contract.
                    await ws.send(bytes([0]))

                    while True:
                        try:
                            msg = await asyncio.wait_for(
                                ws.recv(),
                                timeout=RECV_TIMEOUT_S
                                if got_audio
                                else FIRST_AUDIO_TIMEOUT_S,
                            )
                        except TimeoutError:
                            break
                        except ConnectionClosedOK:
                            break
                        except ConnectionClosedError as err:
                            raise HomeAssistantError(
                                f"BawtHub TTS websocket closed unexpectedly: {err}"
                            ) from err

                        if isinstance(msg, bytes):
                            got_audio = True
                            yield msg
            except Exception as err:
                raise HomeAssistantError(f"BawtHub TTS request failed: {err}") from err

            if not got_audio:
                raise HomeAssistantError("BawtHub TTS returned no audio")

        return TTSAudioResponse("ogg", data_gen())

    async def async_internal_get_tts_audio(
        self, message: str, language: str, options: dict[str, str]
    ) -> tts.TtsAudioType:
        """Fallback for code paths that still request non-streaming bytes."""

        async def _message_stream() -> AsyncGenerator[str]:
            yield message

        response = await self.internal_async_stream_tts_audio(
            TTSAudioRequest(
                language=language, options=options, message_gen=_message_stream()
            )
        )

        chunks: list[bytes] = []
        async for chunk in response.data_gen:
            chunks.append(chunk)
        return response.extension, b"".join(chunks)

    def _refresh_voice_cache_blocking(self, force: bool = False) -> None:
        now = time.monotonic()
        if not force and now < self._voice_cache_until:
            return

        voice_options = _alias_voice_options()
        voice_path_by_id = dict(VOICE_ALIASES)
        catalog_ids: set[str] = set()

        try:
            fetched_voices, fetched_map = _download_voice_catalog(
                self._voices_url, self._headers
            )
            if fetched_voices:
                voice_options = fetched_voices + [
                    v for v in voice_options if v.voice_id not in fetched_map
                ]
                voice_path_by_id.update(fetched_map)
                catalog_ids = set(fetched_map)
                _LOGGER.debug(
                    "Loaded %d dynamic bawthub voices from %s",
                    len(fetched_voices),
                    self._voices_url,
                )
        except Exception as err:
            _LOGGER.warning(
                "Unable to refresh bawthub voices from %s: %s", self._voices_url, err
            )

        self._voice_options = voice_options
        self._voice_path_by_id = voice_path_by_id
        self._catalog_ids = catalog_ids
        # A forced refresh inside the TTL keeps earlier misses (minus voices
        # that have since appeared), so alternating absent IDs fetch once each.
        self._missing_voice_ids = (
            self._missing_voice_ids - set(voice_path_by_id)
            if now < self._voice_cache_until
            else set()
        )
        self._voice_cache_until = now + VOICE_CACHE_TTL_S

    async def async_refresh_voice_cache(self, force: bool = False) -> None:
        await self.hass.async_add_executor_job(
            self._refresh_voice_cache_blocking, force
        )

    def _resolve_voice_selection(self, voice: str) -> str:
        # The voice backend resolves catalog IDs itself (and picks the
        # voice's Pocket stand-in while Moshi sleeps); Moshi itself only
        # understands paths. Aliases always resolve to a path, which the
        # backend maps back to its catalog voice. A path passes through.
        if _is_backend_url(self._url) and voice in self._catalog_ids:
            return voice
        return self._voice_path_by_id.get(voice, voice)


def _alias_voice_options() -> list[Voice]:
    return [
        Voice(voice_id=alias, name=f"{alias} (alias)")
        for alias in sorted(VOICE_ALIASES)
    ]


def _derive_voices_url(tts_url: str) -> str:
    parsed = urlparse(tts_url)
    scheme = "https" if parsed.scheme in ("wss", "https") else "http"
    host = parsed.netloc or "localhost"
    return f"{scheme}://{host}/api/v1/tts/voices?provider=moshi"


def _download_voice_catalog(
    voices_url: str, headers: dict[str, str] | None = None
) -> tuple[list[Voice], dict[str, str]]:
    with urlopen(Request(voices_url, headers=headers or {}), timeout=4) as resp:
        payload = resp.read().decode("utf-8", errors="replace")

    raw = json.loads(payload)
    # /v1/tts/voices returns {"voices": [...]} with the path in `extras`;
    # a configured legacy /v1/voices URL returns a bare list with `source`.
    if isinstance(raw, dict) and isinstance(raw.get("voices"), list):
        raw = raw["voices"]
    if not isinstance(raw, list):
        raise HomeAssistantError(f"Unexpected voices payload type: {type(raw)!r}")

    voice_options: list[Voice] = []
    voice_path_by_id: dict[str, str] = {}

    for item in raw:
        if not isinstance(item, dict):
            continue

        voice_id = str(item.get("id", "")).strip()
        source = item.get("extras") or item.get("source")
        path_on_server = ""
        if isinstance(source, dict):
            path_on_server = str(source.get("path_on_server") or "").strip()

        if not voice_id or not path_on_server:
            continue

        name = str(item.get("name") or voice_id).strip()
        voice_options.append(Voice(voice_id=voice_id, name=name))
        voice_path_by_id[voice_id] = path_on_server

    voice_options.sort(key=lambda v: v.name.lower())
    return voice_options, voice_path_by_id


def _is_backend_url(url: str) -> bool:
    """True for the voice backend's /v1/tts/stream, False for Moshi itself."""
    return urlparse(url).path.rstrip("/").endswith(BACKEND_STREAM_PATH)


def _build_ws_url(base_url: str, voice: str, cfg_alpha: str) -> str:
    parsed = urlparse(base_url)
    scheme = parsed.scheme
    if scheme in ("http", "https"):
        scheme = "ws" if scheme == "http" else "wss"

    path = parsed.path or ""
    if not path.endswith(("/api/tts_streaming", BACKEND_STREAM_PATH)):
        path = path.rstrip("/") + "/api/tts_streaming"

    params = dict(parse_qsl(parsed.query, keep_blank_values=True))
    params["voice"] = voice
    params["cfg_alpha"] = cfg_alpha

    return urlunparse(
        (
            scheme,
            parsed.netloc,
            path,
            parsed.params,
            urlencode(params),
            parsed.fragment,
        )
    )
