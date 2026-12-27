# pyright: reportPrivateUsage=false
"""TASK-4108: voices from every engine play about equally loud."""

from __future__ import annotations

import asyncio
from collections.abc import AsyncIterator
from types import SimpleNamespace
from typing import Any

import numpy as np
import pytest

from bawthub.tts import voice_level
from bawthub.tts.base_provider import TTSAudioChunk, TTSMessage
from bawthub.tts.segmented import SegmentedTTS
from bawthub.tts.settings import get_store
from bawthub.tts.settings.models import PlaybackSettings, TtsVoice
from bawthub.tts.settings.store import (
    MemoryRepository,
    TtsSettingsStore,
    set_store,
)
from bawthub.tts.utterance import stream_engine_voice
from bawthub.tts.voice_level import CEILING, TARGET_DB, VoiceLevel, level_clip

RATE = 24000


@pytest.fixture
def repo(monkeypatch: pytest.MonkeyPatch):
    repo = MemoryRepository()
    monkeypatch.setattr(voice_level, "_heard", {})
    set_store(TtsSettingsStore(repo))
    yield repo
    set_store(None)


def speech(db: float, seconds: float = 16.0) -> np.ndarray:
    """Noise at this level, 0.8 s at a time with 0.8 s pauses."""
    rng = np.random.default_rng(4108)
    pcm = rng.normal(0, 10 ** (db / 20), int(seconds * RATE)).astype(np.float32)
    pcm[(np.arange(pcm.size) // 19200) % 2 == 1] = 0
    return np.clip(pcm, -1, 1)


def level(pcm: np.ndarray) -> float:
    loud = pcm[pcm != 0]
    return 10 * float(np.log10(np.mean(loud**2)))


class Session:
    voice = "v"

    def __init__(self, pcm: np.ndarray) -> None:
        self.pcm = pcm

    async def send(self, _text: str):
        pass

    def follow(self, previous: object) -> None:
        pass

    async def send_eos(self):
        pass

    async def __aenter__(self):
        return self

    async def __aexit__(self, *_exc: object):
        pass

    async def __aiter__(self):
        for i in range(0, self.pcm.size, 1920):
            yield TTSAudioChunk(pcm=self.pcm[i : i + 1920].tolist(), sample_rate=RATE)


async def collect(messages: AsyncIterator[TTSMessage]) -> np.ndarray:
    out = np.concatenate(
        [np.array(m.pcm) async for m in messages if isinstance(m, TTSAudioChunk)]
    )
    while voice_level._saving:
        await asyncio.gather(*voice_level._saving)
    return out


async def render(pcm: np.ndarray, provider: str = "pocket", **kwargs: Any):
    template = SimpleNamespace(
        provider_name=provider, new_session=lambda **_kw: Session(pcm)
    )
    return await collect(stream_engine_voice(template, "v", "hi", **kwargs))  # type: ignore[arg-type]


@pytest.mark.asyncio
@pytest.mark.parametrize("db", [-32.0, -27.0, -12.0])
async def test_a_quiet_and_a_loud_voice_end_up_at_the_same_level(
    repo: MemoryRepository, db: float
):
    pcm = speech(db)
    first = await render(pcm)
    assert np.allclose(first, pcm)  # no stored level yet: played as made
    assert level(await render(pcm)) == pytest.approx(TARGET_DB, abs=0.5)


@pytest.mark.asyncio
async def test_the_level_survives_a_restart(repo: MemoryRepository):
    await render(speech(-30))
    voice_level._heard.clear()
    set_store(TtsSettingsStore(repo))
    assert VoiceLevel("pocket", "v").gain == pytest.approx(10 ** (8 / 20), rel=0.1)


@pytest.mark.asyncio
async def test_a_word_or_two_is_not_enough_to_judge_a_voice(repo: MemoryRepository):
    await render(speech(-30, seconds=1))
    assert VoiceLevel("pocket", "v").gain == 1
    assert not repo.settings


@pytest.mark.asyncio
async def test_the_level_stays_put_through_a_reply(repo: MemoryRepository):
    pcm = speech(-30)

    async def open_next():
        return Session(pcm)

    # The first segment teaches the level; the second must not use it yet.
    tts = SegmentedTTS(None, open_next, level=VoiceLevel("pocket", "v"))  # type: ignore[arg-type]
    await tts.send("one")
    await tts.end_segment()
    out = []
    playing = asyncio.create_task(collect_into(tts, out))
    while sum(len(c) for c in out) < pcm.size:
        await asyncio.sleep(0)
    await tts.send("two")
    await tts.send_eos()
    await playing
    assert np.allclose(np.concatenate(out), np.concatenate((pcm, pcm)))
    assert VoiceLevel("pocket", "v").gain > 2


async def collect_into(tts: SegmentedTTS, out: list[np.ndarray]):
    async for message in tts:
        assert isinstance(message, TTSAudioChunk)
        out.append(np.array(message.pcm))


@pytest.mark.asyncio
async def test_a_louder_voice_never_clips_at_the_default_playback_gain(
    repo: MemoryRepository,
):
    pcm = speech(-32)
    pcm[::5000] = 0.6  # a sharp consonant
    await render(pcm)
    out = await render(pcm)
    assert np.abs(out).max() <= CEILING + 1e-6
    assert CEILING * PlaybackSettings().chat_output_gain <= 1.0001


@pytest.mark.asyncio
async def test_a_changed_voice_is_measured_anew(repo: MemoryRepository):
    row = TtsVoice(
        provider="pocket", voice_id="v", name="V", config={"state_sha256": "a"}
    )
    repo.upsert_voice(row)
    await render(speech(-30))
    assert VoiceLevel("pocket", "v").gain > 2
    row.config = {"state_sha256": "b"}
    repo.upsert_voice(row)
    set_store(TtsSettingsStore(repo))
    assert VoiceLevel("pocket", "v").gain == 1


@pytest.mark.asyncio
async def test_a_preview_of_unsaved_changes_neither_uses_nor_teaches_a_level(
    repo: MemoryRepository,
):
    pcm = speech(-30)
    out = await render(pcm, provider="moshi", session_kwargs={"voice_embedding": 1})
    assert np.allclose(out, pcm) and not repo.settings
    assert level(level_clip(pcm, RATE)) == pytest.approx(TARGET_DB, abs=0.5)


def test_levels_are_not_settings(
    repo: MemoryRepository, caplog: pytest.LogCaptureFixture
):
    store = get_store()
    store.save_voice_level("pocket/v", 1.5, 20)
    assert store.voice_level("pocket/v") == (1.5, 20)
    assert store.is_empty()
    assert "unknown TTS setting" not in caplog.text
