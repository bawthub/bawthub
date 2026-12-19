"""TASK-1793: a slow HF probe must not queue other embedding checks."""

from __future__ import annotations

import asyncio
import time

import httpx
import pytest

from bawthub.tts.moshi_embeddings import (
    MOSHI_EMBEDDING_SUFFIX,
    EmbeddingStatus,
    MoshiEmbeddingIndex,
)

FOLDER = "hf-snapshot://kyutai/tts-voices/**/*.safetensors"


class SlowHf:
    """HEAD handler: paths in ``slow`` stall ``delay`` seconds; ``missing`` 404."""

    def __init__(
        self,
        delay: float,
        slow: set[str],
        missing: frozenset[str] | set[str] = frozenset(),
    ):
        self.delay = delay
        self.slow = slow
        self.missing = missing
        self.calls: list[str] = []

    async def handler(self, request: httpx.Request) -> httpx.Response:
        path = request.url.path.split("/resolve/main/", 1)[1]
        voice = path.removesuffix(MOSHI_EMBEDDING_SUFFIX)
        self.calls.append(voice)
        if voice in self.slow:
            await asyncio.sleep(self.delay)
        return httpx.Response(404 if voice in self.missing else 302)

    def index(self) -> MoshiEmbeddingIndex:
        return MoshiEmbeddingIndex(
            client_factory=lambda: httpx.AsyncClient(
                transport=httpx.MockTransport(self.handler)
            ),
            pins=lambda: None,
            local=set,
        )


@pytest.mark.asyncio
async def test_concurrent_misses_do_not_queue_behind_slow_probe():
    hf = SlowHf(delay=1.0, slow={"slow/a"}, missing={"fast/missing"})
    idx = hf.index()
    slow = asyncio.create_task(idx.status(FOLDER, "slow/a"))
    await asyncio.sleep(0.05)  # slow probe is in flight
    t0 = time.monotonic()
    fast, missing = await asyncio.gather(
        idx.status(FOLDER, "fast/b"), idx.status(FOLDER, "fast/missing")
    )
    assert time.monotonic() - t0 < 0.3
    assert (fast, missing) == (EmbeddingStatus.PRESENT, EmbeddingStatus.MISSING)
    assert not slow.done()
    assert await slow is EmbeddingStatus.PRESENT


@pytest.mark.asyncio
async def test_concurrent_misses_on_same_path_share_one_probe():
    hf = SlowHf(delay=0.2, slow={"v"})
    idx = hf.index()
    results = await asyncio.gather(*(idx.status(FOLDER, "v") for _ in range(5)))
    assert results == [EmbeddingStatus.PRESENT] * 5
    assert hf.calls == ["v"]
    assert await idx.status(FOLDER, "v") is EmbeddingStatus.PRESENT
    assert hf.calls == ["v"]  # cached


@pytest.mark.asyncio
async def test_synthesis_wait_returns_unknown_and_probe_still_fills_cache():
    hf = SlowHf(delay=0.5, slow={"v"}, missing={"v"})
    idx = hf.index()
    t0 = time.monotonic()
    assert await idx.status(FOLDER, "v", wait=0.05) is EmbeddingStatus.UNKNOWN
    assert time.monotonic() - t0 < 0.3
    # A waiting caller joins the same in-flight probe, not a new one.
    assert await idx.status(FOLDER, "v") is EmbeddingStatus.MISSING
    assert hf.calls == ["v"]
    assert idx.cached(FOLDER, "v") is EmbeddingStatus.MISSING


@pytest.mark.asyncio
@pytest.mark.parametrize("abandon", ["deadline", "cancel"])
async def test_detached_probe_error_is_logged_not_unretrieved(
    abandon: str, caplog: pytest.LogCaptureFixture
):
    async def boom(request: httpx.Request) -> httpx.Response:
        await asyncio.sleep(0.1)
        raise ValueError("unexpected")

    idx = MoshiEmbeddingIndex(
        client_factory=lambda: httpx.AsyncClient(transport=httpx.MockTransport(boom)),
        pins=lambda: None,
    )
    loop = asyncio.get_running_loop()
    unhandled: list[dict] = []
    loop.set_exception_handler(lambda _l, ctx: unhandled.append(ctx))
    try:
        if abandon == "deadline":
            assert await idx.status(FOLDER, "v", wait=0.01) is EmbeddingStatus.UNKNOWN
        else:
            caller = asyncio.create_task(idx.status(FOLDER, "v"))
            await asyncio.sleep(0.02)
            caller.cancel()
        await asyncio.sleep(0.2)
        import gc

        gc.collect()
        await asyncio.sleep(0)
    finally:
        loop.set_exception_handler(None)
    assert unhandled == []
    assert "Moshi embedding check for kyutai/tts-voices/v failed" in caplog.text
    assert idx.cached(FOLDER, "v") is None


@pytest.mark.asyncio
async def test_cancelled_caller_does_not_cancel_shared_probe():
    hf = SlowHf(delay=0.2, slow={"v"})
    idx = hf.index()
    first = asyncio.create_task(idx.status(FOLDER, "v"))
    await asyncio.sleep(0.05)
    second = asyncio.create_task(idx.status(FOLDER, "v"))
    await asyncio.sleep(0)
    first.cancel()
    assert await second is EmbeddingStatus.PRESENT
    assert hf.calls == ["v"]


@pytest.mark.asyncio
async def test_pinned_repo_answers_from_manifest_without_network():
    from bawthub.tts.moshi_voice_pins import voice_pins

    hf = SlowHf(delay=0, slow=set())
    idx = MoshiEmbeddingIndex(
        client_factory=lambda: httpx.AsyncClient(
            transport=httpx.MockTransport(hf.handler)
        ),
        local=set,
    )
    pins = voice_pins()
    assert pins is not None and pins.repo == "kyutai/tts-voices"
    present = next(p for p in pins.files if p.endswith(MOSHI_EMBEDDING_SUFFIX))
    voice = present.removesuffix(MOSHI_EMBEDDING_SUFFIX)
    assert await idx.status(FOLDER, voice) is EmbeddingStatus.PRESENT
    assert await idx.status(FOLDER, "no/such-voice.wav") is EmbeddingStatus.MISSING
    assert hf.calls == []


@pytest.mark.asyncio
async def test_local_voice_is_present_without_manifest_or_network():
    """TASK-3464: a hand-placed embedding (curated ``local``) is not on HF."""
    hf = SlowHf(delay=0, slow=set())
    idx = MoshiEmbeddingIndex(
        client_factory=lambda: httpx.AsyncClient(
            transport=httpx.MockTransport(hf.handler)
        ),
        local=lambda: {"blends/a-b.wav"},
    )
    assert await idx.status(FOLDER, "blends/a-b.wav") is EmbeddingStatus.PRESENT
    assert idx.cached(FOLDER, "blends/a-b.wav") is EmbeddingStatus.PRESENT
    assert await idx.status(FOLDER, "no/such-voice.wav") is EmbeddingStatus.MISSING
    assert hf.calls == []


def test_local_voice_paths_reads_curated_local_rows(monkeypatch: pytest.MonkeyPatch):
    from bawthub.tts import moshi_embeddings
    from bawthub.tts.settings import models

    rows = [
        models.TtsVoice(
            provider="moshi",
            voice_id="a",
            name="A",
            config={"path_on_server": "blends/a.wav", "local": True},
        ),
        models.TtsVoice(
            provider="moshi",
            voice_id="b",
            name="B",
            config={"path_on_server": "vctk/b.wav"},
        ),
    ]

    class Store:
        def voices(self, provider: str) -> list[models.TtsVoice]:
            assert provider == "moshi"
            return rows

    monkeypatch.setattr("bawthub.tts.settings.get_store", lambda: Store())
    assert moshi_embeddings.local_voice_paths() == {"blends/a.wav"}
    assert models.MoshiVoiceConfig(path_on_server="x.wav", local=True).local
