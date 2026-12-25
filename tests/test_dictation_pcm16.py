"""TASK-3255: the Android app streams raw PCM16 to /v1/stt/dictate?format=pcm16."""

import asyncio
import struct

import numpy as np
import pytest

from bawthub import stt_final_pass
from bawthub.stt import dictation_route
from bawthub.stt.opus_input import float32_to_pcm16, pcm16_to_float32
from bawthub.transcript_cleanup import Cleanup


def test_pcm16_scales_to_float32():
    data = struct.pack("<3h", 0, 16384, -32768)
    out = pcm16_to_float32(data)
    assert out.dtype == np.float32
    assert out.tolist() == [0.0, 0.5, -1.0]


def test_pcm16_drops_a_trailing_odd_byte():
    assert pcm16_to_float32(struct.pack("<h", 100) + b"\x01").size == 1


def test_float32_clips_to_pcm16():
    out = float32_to_pcm16(np.array([0.0, 1.0, -1.0, 2.0], np.float32))
    assert struct.unpack("<4h", out) == (0, 32767, -32767, 32767)


# --- TASK-3252: dictation gets the name-aware re-read before cleanup --------


def test_clip_is_kept_only_while_it_fits(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(stt_final_pass, "configured", lambda: True)
    clip = dictation_route.DictationClip()
    clip.add(np.ones(24000, np.float32))
    assert clip.audio().size == 24000
    clip.add(np.ones(28 * 24000, np.float32))
    assert clip.audio().size == 0
    monkeypatch.setattr(stt_final_pass, "configured", lambda: False)
    off = dictation_route.DictationClip()
    off.add(np.ones(10, np.float32))
    assert off.audio().size == 0


def test_done_text_is_reread_then_cleaned(monkeypatch: pytest.MonkeyPatch) -> None:
    seen: list[tuple[int, str, str]] = []

    async def reread(
        audio: np.ndarray,
        raw: str,
        *,
        source: str,
        last_reply: str = "",
        timeout_sec: float = 2.0,
    ) -> str:
        seen.append((audio.size, raw, source))
        # Short enough that the client's stop timer still sees ``done``.
        assert timeout_sec == stt_final_pass.DICTATION_TIMEOUT_SEC
        return "use Fable"

    async def clean(
        text: str, recent: list[dict[str, str]], bot_id: str | None = None
    ) -> Cleanup:
        return Cleanup(text + ".")

    async def settings() -> stt_final_pass.Settings:
        return stt_final_pass.Settings(True, ("Fable", "Scout"))

    monkeypatch.setattr(stt_final_pass, "reread", reread)
    monkeypatch.setattr(dictation_route, "clean_transcript", clean)
    monkeypatch.setattr(stt_final_pass, "configured", lambda: True)
    monkeypatch.setattr(stt_final_pass, "settings", settings)
    clip = dictation_route.DictationClip()
    clip.add(np.ones(4800, np.float32))
    out = asyncio.run(dictation_route.final_text("use babel", clip))
    assert out == "use Fable."
    assert seen == [(4800, "use babel", "dictation")]

    async def keep(audio: np.ndarray, raw: str, **_: object) -> None:
        return None

    async def same(
        text: str, recent: list[dict[str, str]], bot_id: str | None = None
    ) -> Cleanup:
        return Cleanup(text, drop=True)

    monkeypatch.setattr(stt_final_pass, "reread", keep)
    monkeypatch.setattr(dictation_route, "clean_transcript", same)
    assert asyncio.run(dictation_route.final_text("use babel", clip)) is None

    # Cleanup that loses a vocabulary name keeps the re-read wording.
    async def loses(
        text: str, recent: list[dict[str, str]], bot_id: str | None = None
    ) -> Cleanup:
        return Cleanup("And I'll see what he thinks.")

    monkeypatch.setattr(dictation_route, "clean_transcript", loses)
    live = "and ask Scout what he thinks"
    assert asyncio.run(dictation_route.final_text(live, clip)) is None
