"""A Moshi voice's saved speed: faster speech, same pitch, matching timings."""

import asyncio
import time
from collections.abc import Iterator

import msgpack
import numpy as np
import pytest
import websockets

from bawthub.constants import SAMPLE_RATE
from bawthub.tts import moshi_provider
from bawthub.tts.base_provider import TTSAudioChunk, TTSWordTiming
from bawthub.tts.moshi_provider import MoshiTTSProvider
from bawthub.tts.settings.models import VoiceUpsert
from bawthub.tts.settings.store import MemoryRepository, TtsSettingsStore, set_store
from bawthub.tts.voice_speed import saved_speed

FRAME = 1920  # Moshi's 80 ms
TONE_HZ = 200


@pytest.fixture
def store() -> Iterator[TtsSettingsStore]:
    store = TtsSettingsStore(MemoryRepository())
    set_store(store)
    yield store
    set_store(None)


class _Tone:
    """A session speaking a steady tone, with a word at every half second."""

    def __init__(self, seconds: float):
        t = np.arange(int(seconds * SAMPLE_RATE)) / SAMPLE_RATE
        pcm = (0.3 * np.sin(2 * np.pi * TONE_HZ * t)).tolist()
        self.frames: list[bytes] = []
        for i in range(0, len(pcm), FRAME):
            self.frames.append(
                msgpack.packb({"type": "Audio", "pcm": pcm[i : i + FRAME]})
            )
        for i in range(int(seconds * 2)):
            word = {
                "type": "Text",
                "text": "w",
                "start_s": i / 2,
                "stop_s": i / 2 + 0.4,
            }
            self.frames.append(msgpack.packb(word))

    async def recv(self) -> bytes:
        if not self.frames:
            raise websockets.ConnectionClosedOK(None, None)
        return self.frames.pop(0)

    async def send(self, _payload: bytes) -> None: ...

    async def close(self) -> None: ...


async def _speak(provider: MoshiTTSProvider, seconds: float):
    provider.websocket = _Tone(seconds)  # type: ignore[assignment]
    out = [msg async for msg in provider]
    pcm = np.concatenate([np.array(m.pcm) for m in out if isinstance(m, TTSAudioChunk)])
    return pcm, [m for m in out if isinstance(m, TTSWordTiming)]


def _pitch(pcm: np.ndarray) -> float:
    spectrum = np.abs(np.fft.rfft(pcm * np.hanning(len(pcm))))
    return float(np.argmax(spectrum)) * SAMPLE_RATE / len(pcm)


@pytest.mark.parametrize("speed", [0.8, 1.25, 1.5])
def test_speed_changes_length_and_word_times_but_not_pitch(speed: float):
    provider = MoshiTTSProvider(paced=False, speed=speed)
    pcm, words = asyncio.run(_speak(provider, 4))
    assert len(pcm) / SAMPLE_RATE == pytest.approx(4 / speed, abs=0.05)
    assert _pitch(pcm) == pytest.approx(TONE_HZ, abs=1)
    assert [w.start_s for w in words] == pytest.approx(
        [i / 2 / speed for i in range(8)]
    )
    assert words[0].stop_s == pytest.approx(0.4 / speed)
    assert provider.received_samples == provider.received_samples_yielded == len(pcm)


def test_normal_speed_passes_audio_through_untouched(monkeypatch: pytest.MonkeyPatch):
    def refuse(*_: object) -> None:
        raise AssertionError("stretched at normal speed")

    monkeypatch.setattr(moshi_provider, "SpeedStretcher", refuse)
    sent = [x for f in _Tone(1).frames for x in msgpack.unpackb(f).get("pcm", [])]
    pcm, _ = asyncio.run(_speak(MoshiTTSProvider(paced=False), 1))
    # Only the first 20 ms differ: a session eases in (TASK-3834).
    eased = SAMPLE_RATE // 50
    assert len(pcm) == len(sent)
    assert pcm[eased:].tolist() == sent[eased:]


def test_paced_audio_plays_in_the_shorter_time():
    async def run() -> tuple[float, int]:
        provider = MoshiTTSProvider(speed=1.5, get_time=time.monotonic)
        start = time.monotonic()
        pcm, _ = await _speak(provider, 3)
        return time.monotonic() - start, len(pcm)

    elapsed, samples = asyncio.run(run())
    assert samples / SAMPLE_RATE == pytest.approx(2, abs=0.05)
    assert elapsed < 2.2


def test_words_stay_in_step_across_sessions(monkeypatch: pytest.MonkeyPatch):
    provider = MoshiTTSProvider(paced=False, speed=1.25)
    provider._next_sessions.append([])  # pyright: ignore[reportPrivateUsage]

    async def dial(_self: MoshiTTSProvider) -> _Tone:
        return _Tone(2)

    monkeypatch.setattr(MoshiTTSProvider, "_dial", dial)
    pcm, words = asyncio.run(_speak(provider, 2))
    assert len(pcm) / SAMPLE_RATE == pytest.approx(3.2, abs=0.1)
    # The second session's first word starts where the first one's audio ended.
    assert words[4].start_s == pytest.approx(1.6, abs=0.05)


def test_saved_speed_follows_the_recording(store: TtsSettingsStore):
    config = {"path_on_server": "a/deep.wav"}
    store.put_voice("moshi", "deep", VoiceUpsert(config=config))
    assert saved_speed("a/deep.wav") == saved_speed("other.wav") == 1.0
    store.put_voice("moshi", "deep", VoiceUpsert(config={**config, "speed": 1.25}))
    assert saved_speed("a/deep.wav") == 1.25
    assert saved_speed("other.wav") == 1.0
    # A hidden voice on the same recording doesn't decide its speed.
    hidden = {**config, "speed": 0.8}
    store.put_voice("moshi", "a-hidden", VoiceUpsert(enabled=False, config=hidden))
    assert saved_speed("a/deep.wav") == 1.25
    with pytest.raises(ValueError):
        store.put_voice("moshi", "deep", VoiceUpsert(config={**config, "speed": 3}))


def test_a_voice_without_a_speed_follows_the_site(store: TtsSettingsStore):
    config = {"path_on_server": "a/deep.wav"}
    store.put_voice("moshi", "deep", VoiceUpsert(config=config))
    store.patch_settings("playback", {"speech_speed": 1.1})
    assert saved_speed("a/deep.wav") == saved_speed("other.wav") == 1.1
    unsaved_mix = MoshiTTSProvider(voice_embedding=[[0.0]])
    assert vars(unsaved_mix)["_speed"] == 1.1
    # Normal, saved on purpose, is not the same as nothing saved.
    store.put_voice("moshi", "deep", VoiceUpsert(config={**config, "speed": 1.0}))
    assert saved_speed("a/deep.wav") == 1.0
