"""BawtHub websocket-backed STT provider for Home Assistant."""

from __future__ import annotations

import asyncio
import contextlib
import logging
import random
from collections.abc import AsyncGenerator, AsyncIterable

import msgpack
import numpy as np
import websockets
from homeassistant.components import stt
from homeassistant.core import HomeAssistant
from homeassistant.helpers.typing import ConfigType, DiscoveryInfoType

_LOGGER = logging.getLogger(__name__)

DEFAULT_URL = "ws://localhost:8090/api/asr-streaming"
DEFAULT_LANGUAGE = "en-US"
TARGET_SAMPLE_RATE = 24000
TARGET_CHANNELS = 1
FRAME_SAMPLES = 1920
FRAME_BYTES = FRAME_SAMPLES * 2  # s16le
FRAME_TIME_SEC = FRAME_SAMPLES / TARGET_SAMPLE_RATE
# The recognizer can name the last word (a number most of all) well over a second
# after it was said, but answers a marker after half a second of audio. This much
# silence goes first; it is processed far faster than real time.
TAIL_SILENCE_FRAMES = 20  # 1.6 s
POST_SEND_MAX_WAIT_S = 15
API_HEADERS = {"kyutai-api-key": "public_token"}


async def async_get_engine(
    hass: HomeAssistant,
    config: ConfigType,
    discovery_info: DiscoveryInfoType | None = None,
) -> "BawtHubSTTProvider":
    """Set up BawtHub STT provider from YAML config."""
    source = discovery_info or config or {}
    url = str(source.get("url", DEFAULT_URL))
    language = str(source.get("language", DEFAULT_LANGUAGE))
    return BawtHubSTTProvider(url=url, language=language)


class BawtHubSTTProvider(stt.Provider):
    """BawtHub STT provider."""

    def __init__(self, url: str, language: str) -> None:
        self._url = _build_ws_url(url)
        self._language = language

    @property
    def supported_languages(self) -> list[str]:
        return [self._language, "en", "en-US"]

    @property
    def supported_formats(self) -> list[stt.AudioFormats]:
        return [stt.AudioFormats.WAV, stt.AudioFormats.OGG]

    @property
    def supported_codecs(self) -> list[stt.AudioCodecs]:
        return [stt.AudioCodecs.PCM, stt.AudioCodecs.OPUS]

    @property
    def supported_bit_rates(self) -> list[stt.AudioBitRates]:
        return [
            stt.AudioBitRates.BITRATE_8,
            stt.AudioBitRates.BITRATE_16,
            stt.AudioBitRates.BITRATE_24,
            stt.AudioBitRates.BITRATE_32,
        ]

    @property
    def supported_sample_rates(self) -> list[stt.AudioSampleRates]:
        return [
            stt.AudioSampleRates.SAMPLERATE_8000,
            stt.AudioSampleRates.SAMPLERATE_11000,
            stt.AudioSampleRates.SAMPLERATE_16000,
            stt.AudioSampleRates.SAMPLERATE_18900,
            stt.AudioSampleRates.SAMPLERATE_22000,
            stt.AudioSampleRates.SAMPLERATE_32000,
            stt.AudioSampleRates.SAMPLERATE_37800,
            stt.AudioSampleRates.SAMPLERATE_44100,
            stt.AudioSampleRates.SAMPLERATE_48000,
        ]

    @property
    def supported_channels(self) -> list[stt.AudioChannels]:
        return [stt.AudioChannels.CHANNEL_MONO, stt.AudioChannels.CHANNEL_STEREO]

    async def async_process_audio_stream(
        self, metadata: stt.SpeechMetadata, stream: AsyncIterable[bytes]
    ) -> stt.SpeechResult:
        """Process an audio stream through BawtHub STT websocket."""
        marker_id = random.randint(1, int(1e9))
        chunks: list[str] = []
        input_chunk_count = 0
        input_bytes = 0
        frame_count = 0
        audio_sent = False
        ws_error: list[str] = []

        async def _counted_stream() -> AsyncIterable[bytes]:
            nonlocal input_chunk_count, input_bytes
            async for chunk in stream:
                input_chunk_count += 1
                input_bytes += len(chunk)
                yield chunk

        try:
            async with websockets.connect(
                self._url,
                additional_headers=API_HEADERS,
                open_timeout=10,
                close_timeout=2,
                max_size=None,
            ) as ws:
                ready_message_bytes = await asyncio.wait_for(ws.recv(), timeout=10)
                if not isinstance(ready_message_bytes, bytes):
                    raise RuntimeError("Unexpected text STT startup message")
                ready_message = msgpack.unpackb(ready_message_bytes)
                if ready_message.get("type") == "Error":
                    raise RuntimeError(
                        ready_message.get("message", "unknown STT error")
                    )
                if ready_message.get("type") != "Ready":
                    raise RuntimeError(
                        f"Unexpected STT startup message: {ready_message}"
                    )

                async def _reader_loop() -> None:
                    while True:
                        try:
                            msg_bytes = await ws.recv()
                        except websockets.ConnectionClosed:
                            break

                        if not isinstance(msg_bytes, bytes):
                            raise RuntimeError("Unexpected text STT response")
                        msg = msgpack.unpackb(msg_bytes)
                        msg_type = msg.get("type")

                        if msg_type == "Word":
                            text = str(msg.get("text", ""))
                            if text:
                                chunks.append(text)
                        elif msg_type == "Marker" and msg.get("id") == marker_id:
                            break  # every word before it has arrived
                        elif msg_type == "Error":
                            ws_error.append(
                                str(msg.get("message", "unknown STT error"))
                            )
                            break

                reader_task = asyncio.create_task(_reader_loop())

                async with contextlib.aclosing(
                    _audio_to_pcm_frames(metadata, _counted_stream())
                ) as frames:
                    async for pcm in frames:
                        frame_count += 1
                        payload = {
                            "type": "Audio",
                            "pcm": (pcm.astype(np.float32) / 32768.0).tolist(),
                        }
                        audio_bytes = msgpack.packb(
                            payload, use_bin_type=True, use_single_float=True
                        )
                        if audio_bytes is None:
                            raise RuntimeError("Could not serialize STT audio frame")
                        await ws.send(audio_bytes)

                marker_bytes = msgpack.packb(
                    {"type": "Marker", "id": marker_id}, use_bin_type=True
                )
                silence_bytes = msgpack.packb(
                    {
                        "type": "Audio",
                        "pcm": np.zeros(FRAME_SAMPLES, dtype=np.float32).tolist(),
                    },
                    use_bin_type=True,
                    use_single_float=True,
                )
                if marker_bytes is None or silence_bytes is None:
                    raise RuntimeError("Could not serialize STT end of audio")
                for _ in range(TAIL_SILENCE_FRAMES):
                    await ws.send(silence_bytes)
                await ws.send(marker_bytes)
                audio_sent = True

                # The server answers the marker once it has heard its own
                # processing delay of audio after it: send silence until then.
                try:
                    async with asyncio.timeout(POST_SEND_MAX_WAIT_S):
                        while not reader_task.done():
                            await ws.send(silence_bytes)
                            await asyncio.wait(
                                {reader_task}, timeout=FRAME_TIME_SEC / 4
                            )
                        await reader_task
                except TimeoutError:
                    raise RuntimeError("timeout waiting for STT finalization") from None
                finally:
                    reader_task.cancel()

                if ws_error:
                    raise RuntimeError(ws_error[0])

        except Exception as err:
            text = " ".join(chunks).strip()
            # A partial transcript is only usable once all audio was sent;
            # otherwise HA would run a truncated command. A server-reported
            # recognition error is never a success, however much was sent.
            if text and audio_sent and not ws_error:
                _LOGGER.warning(
                    (
                        "BawtHub STT request interrupted (%s); "
                        "returning partial transcript "
                        "(chunks=%s bytes=%s frames=%s words=%s)"
                    ),
                    err,
                    input_chunk_count,
                    input_bytes,
                    frame_count,
                    len(chunks),
                )
                return stt.SpeechResult(text=text, result=stt.SpeechResultState.SUCCESS)

            _LOGGER.exception(
                (
                    "BawtHub STT request failed: %s "
                    "(chunks=%s bytes=%s frames=%s words=%s metadata=%s)"
                ),
                err,
                input_chunk_count,
                input_bytes,
                frame_count,
                len(chunks),
                metadata,
            )
            return stt.SpeechResult(text=None, result=stt.SpeechResultState.ERROR)

        text = " ".join(chunks).strip()
        if not text:
            return stt.SpeechResult(text=None, result=stt.SpeechResultState.ERROR)

        return stt.SpeechResult(text=text, result=stt.SpeechResultState.SUCCESS)


async def _audio_to_pcm_frames(
    metadata: stt.SpeechMetadata,
    stream: AsyncIterable[bytes],
) -> AsyncGenerator[np.ndarray]:
    """Convert incoming STT stream to 24kHz mono PCM frames for BawtHub STT."""

    sample_rate = (
        int(metadata.sample_rate.value)
        if hasattr(metadata.sample_rate, "value")
        else int(metadata.sample_rate)
    )
    channels = (
        int(metadata.channel.value)
        if hasattr(metadata.channel, "value")
        else int(metadata.channel)
    )

    command = [
        "ffmpeg",
        "-hide_banner",
        "-loglevel",
        "error",
    ]

    # Assist Satellite frequently sends PCM as raw s16le chunks even when format reports WAV.
    # Decode PCM path as raw samples to avoid ffmpeg exiting on missing/partial WAV headers.
    if metadata.codec == stt.AudioCodecs.PCM:
        command.extend(
            [
                "-f",
                "s16le",
                "-ac",
                str(channels),
                "-ar",
                str(sample_rate),
            ]
        )
    else:
        input_format = (
            metadata.format.value
            if hasattr(metadata.format, "value")
            else str(metadata.format)
        )
        command.extend(["-f", input_format])

    command.extend(
        [
            "-i",
            "pipe:0",
            "-f",
            "s16le",
            "-ac",
            str(TARGET_CHANNELS),
            "-ar",
            str(TARGET_SAMPLE_RATE),
            "pipe:1",
        ]
    )

    process = await asyncio.create_subprocess_exec(
        *command,
        stdin=asyncio.subprocess.PIPE,
        stdout=asyncio.subprocess.PIPE,
        stderr=asyncio.subprocess.PIPE,
    )

    assert process.stdin is not None
    assert process.stdout is not None

    async def write_input() -> None:
        assert process.stdin is not None
        try:
            async for chunk in stream:
                process.stdin.write(chunk)
                await process.stdin.drain()
        finally:
            process.stdin.close()

    writer_task = asyncio.create_task(write_input())
    finished = False

    try:
        pending = b""
        while True:
            chunk = await process.stdout.read(8192)
            if not chunk:
                break

            pending += chunk
            while len(pending) >= FRAME_BYTES:
                frame = pending[:FRAME_BYTES]
                pending = pending[FRAME_BYTES:]
                pcm = np.frombuffer(frame, dtype=np.int16)
                if pcm.size:
                    yield pcm

        # Flush tail if we have at least one sample left.
        tail_len = len(pending) - (len(pending) % 2)
        if tail_len >= 2:
            tail = pending[:tail_len]
            pcm = np.frombuffer(tail, dtype=np.int16)
            if pcm.size:
                yield pcm
        finished = True
    finally:
        if not finished:
            # Abandoned (consumer error/cancel) or failed: nobody reads stdout,
            # so waiting on ffmpeg or the writer would hang. Tear both down.
            writer_task.cancel()
            if process.returncode is None:
                with contextlib.suppress(ProcessLookupError):
                    process.kill()
            with contextlib.suppress(BaseException):
                await writer_task
            # A paused stdout transport keeps wait() pending even after the
            # kill; drain both pipes to EOF so the transport can close.
            with contextlib.suppress(Exception):
                await asyncio.gather(
                    process.stdout.read(),
                    process.stderr.read() if process.stderr else asyncio.sleep(0),
                )
            await process.wait()
        else:
            await writer_task
            ret = await process.wait()
            if ret != 0:
                assert process.stderr is not None
                err = (await process.stderr.read()).decode("utf-8", errors="replace")
                raise RuntimeError(f"ffmpeg conversion failed ({ret}): {err}")


def _build_ws_url(base_url: str) -> str:
    if base_url.startswith("http://"):
        base_url = "ws://" + base_url[len("http://") :]
    if base_url.startswith("https://"):
        base_url = "wss://" + base_url[len("https://") :]
    if "/api/asr-streaming" not in base_url:
        return base_url.rstrip("/") + "/api/asr-streaming"
    return base_url
