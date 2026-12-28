"""A stretch of a reply waiting its turn keeps its Moshi connection (TASK-4568)."""

import asyncio
import functools
from types import SimpleNamespace

import msgpack
import pytest
import websockets

from bawthub.constants import SAMPLE_RATE
from bawthub.tts import moshi_provider
from bawthub.tts.base_provider import TTSAudioChunk
from bawthub.tts.moshi_provider import MoshiTTSProvider
from bawthub.tts.segmented import SegmentedTTS

FRAMES = 60
FRAME = SAMPLE_RATE // 10


async def _moshi(ws: websockets.ServerConnection) -> None:
    """Speaks FRAMES frames for the first text and closes after EOS."""
    await ws.send(msgpack.packb({"type": "Ready"}))
    async for payload in ws:
        assert isinstance(payload, bytes)
        if msgpack.unpackb(payload)["type"] == "Eos":
            return
        for _ in range(FRAMES):
            await ws.send(msgpack.packb({"type": "Audio", "pcm": [0.0] * FRAME}))


@pytest.mark.parametrize("ended", [True, False])
def test_audio_waiting_behind_another_stretch_is_not_lost(
    monkeypatch: pytest.MonkeyPatch, ended: bool
):
    async def awake() -> None:
        return None

    monkeypatch.setattr(
        "bawthub.tts.idle_sleep.get_tts_power",
        lambda: SimpleNamespace(ensure_awake=awake),
    )
    monkeypatch.setattr(moshi_provider, "saved_speed", lambda _voice: 1.0)
    # The real keepalive gives up after 40 s; the same thing, sooner.
    monkeypatch.setattr(
        moshi_provider.websockets,
        "connect",
        functools.partial(websockets.connect, ping_interval=0.1, ping_timeout=0.2),
    )

    async def run() -> int:
        async with websockets.serve(_moshi, "127.0.0.1", 0) as server:
            port = next(iter(server.sockets)).getsockname()[1]

            async def local(_self: MoshiTTSProvider) -> SimpleNamespace:
                return SimpleNamespace(
                    url=f"ws://127.0.0.1:{port}", headers={}, error=None
                )

            monkeypatch.setattr(MoshiTTSProvider, "_server", local)

            async def open_next() -> MoshiTTSProvider:
                provider = MoshiTTSProvider(paced=False)
                await provider.start_up()
                return provider

            samples = 0
            async with SegmentedTTS(None, open_next, fail_fast=True) as speech:
                await speech.send("The first stretch. ")
                await speech.end_segment()
                await speech.send("The second stretch. ")
                if ended:
                    await speech.send_eos()
                # The first stretch is still being spoken.
                await asyncio.sleep(1)
                if not ended:
                    await speech.send_eos()
                async for message in speech:
                    if isinstance(message, TTSAudioChunk):
                        samples += len(message.pcm)
            return samples

    assert asyncio.run(run()) == 2 * FRAMES * FRAME
