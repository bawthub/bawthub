"""Every voice about equally loud, whichever engine speaks it (TASK-4108).

Engines and cloned recordings differ by 10 dB and more. Each voice's level is
learned from its own speech over its first minute or so and kept in the
settings store; a reply gets one fixed gain from it, chosen before its first
word, so the level never moves inside a reply. Calls, replies read aloud and
rendered clips all play through :meth:`VoiceLevel.through`.

A voice heard for the first time has no level yet and plays as the engine made
it, while it is being measured. The user's Volume and the Playback gain apply
afterwards, on the page.
"""

from __future__ import annotations

import asyncio
import hashlib
import json
import logging
import math
from collections.abc import AsyncIterator

import numpy as np

from bawthub.tts.base_provider import TTSAudioChunk, TTSMessage

logger = logging.getLogger(__name__)

# The average of the stock Moshi voices, which the Playback gain is tuned for.
TARGET_DB = -22.0
MAX_CHANGE_DB = 12.0
# Loudness is the mean power of 0.4 s blocks, leaving out pauses: blocks below
# SILENCE, or 10 dB below the average of the rest (the gates of ITU BS.1770).
BLOCK_S = 0.4
SILENCE = 1e-5
RELATIVE_GATE = 0.1
# One sentence can be 2 dB off a voice's average. A level is used from about
# 5 s of speech on and refined up to a minute, then left alone.
MIN_BLOCKS = 12
ENOUGH_BLOCKS = 150
# The default Playback gain (2.6) takes this to full scale. A voice made louder
# is rounded off below it, so the boost itself never clips.
CEILING = 1 / 2.6
KNEE = 0.8 * CEILING

# Blocks measured per voice: (summed power, count).
Heard = tuple[float, int]
_heard: dict[str, Heard] = {}
_saving: set[asyncio.Task[None]] = set()


def _speech(powers: list[float]) -> Heard:
    loud = np.array([p for p in powers if p > SILENCE])
    if loud.size:
        loud = loud[loud > loud.mean() * RELATIVE_GATE]
    return float(loud.sum()), int(loud.size)


def _gain(heard: Heard) -> float:
    power, blocks = heard
    if blocks < MIN_BLOCKS:
        return 1.0
    change = TARGET_DB - 10 * math.log10(power / blocks)
    return 10 ** (max(-MAX_CHANGE_DB, min(MAX_CHANGE_DB, change)) / 20)


def _apply(pcm: np.ndarray, gain: float) -> np.ndarray:
    out = pcm * gain
    if gain > 1:
        size = np.abs(out)
        room = CEILING - KNEE
        rounded = np.sign(out) * (KNEE + room * np.tanh((size - KNEE) / room))
        out = np.where(size > KNEE, rounded, out)
    return out


def voice_key(provider: str, engine_voice: str | None) -> str:
    """Names what is speaking: a re-cloned or re-mixed voice is measured anew."""
    from bawthub.tts.settings import get_store
    from bawthub.tts.voice_speed import saved_voice_config

    if provider == "moshi":
        # A Moshi engine voice is a file path, not the saved voice's ID.
        config = saved_voice_config(engine_voice)
    else:
        row = get_store().voice(provider, engine_voice or "")
        config = row.config if row is not None else {}
    sound = {
        k: config[k]
        for k in ("mix", "state_sha256", "style", "style_degree", "role")
        if config.get(k) is not None
    }
    key = f"{provider}/{engine_voice or 'default'}"
    if sound:
        text = json.dumps(sound, sort_keys=True)
        key += "#" + hashlib.sha256(text.encode()).hexdigest()[:12]
    return key


def _load(key: str) -> Heard:
    from bawthub.tts.settings import get_store

    if key not in _heard:
        stored = get_store().voice_level(key)
        if stored is None:
            return 0.0, 0
        _heard[key] = stored
    return _heard[key]


def _save(key: str, heard: Heard) -> None:
    from bawthub.tts.settings import get_store

    try:
        get_store().save_voice_level(key, *heard)
    except Exception as exc:  # it is measured again after a restart
        logger.warning("Could not save the level of voice %s: %r", key, exc)


class VoiceLevel:
    """One reply's gain, and the ear that measures the voice while it speaks."""

    def __init__(self, provider: str | None, engine_voice: str | None) -> None:
        self._key: str | None = None
        self.gain = 1.0
        if not isinstance(provider, str):
            return
        try:
            self._key = voice_key(provider, engine_voice)
            self.gain = _gain(_load(self._key))
        except Exception as exc:  # speech matters more than its level
            logger.warning("No level for voice %s: %r", engine_voice, exc)

    async def through(
        self, messages: AsyncIterator[TTSMessage]
    ) -> AsyncIterator[TTSMessage]:
        """The same messages, with the audio at this reply's gain."""
        powers: list[float] = []
        rest = np.zeros(0, dtype=np.float32)
        try:
            async for message in messages:
                if isinstance(message, TTSAudioChunk) and message.pcm:
                    pcm = np.asarray(message.pcm, dtype=np.float32)
                    rest = np.concatenate((rest, pcm))
                    size = int(BLOCK_S * message.sample_rate)
                    while rest.size >= size:
                        powers.append(float(np.mean(rest[:size] ** 2)))
                        rest = rest[size:]
                    if self.gain != 1:
                        message = TTSAudioChunk(
                            pcm=_apply(pcm, self.gain).tolist(),
                            sample_rate=message.sample_rate,
                        )
                yield message
        finally:
            self._learn(powers)

    def _learn(self, powers: list[float]) -> None:
        if self._key is None:
            return
        power, blocks = _speech(powers)
        known_power, known = _load(self._key)
        if not blocks or known >= ENOUGH_BLOCKS:
            return
        heard = _heard[self._key] = (known_power + power, known + blocks)
        if heard[1] >= MIN_BLOCKS:
            task = asyncio.create_task(asyncio.to_thread(_save, self._key, heard))
            _saving.add(task)
            task.add_done_callback(_saving.discard)


def level_clip(pcm: np.ndarray, sample_rate: int) -> np.ndarray:
    """A whole clip of a voice that isn't saved yet, as loud as it will be."""
    size = int(BLOCK_S * sample_rate)
    power, blocks = _speech(
        [float(np.mean(pcm[i : i + size] ** 2)) for i in range(0, pcm.size, size)]
    )
    # Too short to judge a voice for good, but this clip is all there is.
    return _apply(
        pcm, _gain((power / blocks * MIN_BLOCKS, MIN_BLOCKS)) if blocks else 1.0
    )


__all__ = ["VoiceLevel", "level_clip", "voice_key"]
