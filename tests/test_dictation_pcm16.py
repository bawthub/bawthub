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


def test_stop_sends_enough_silence_before_the_marker() -> None:
    """TASK-4035: the last word can come 1.6 s after it was said."""
    sent: list[str] = []

    class FakeSTT:
        delay_sec = 0.5

        async def send_audio(self, audio: np.ndarray) -> None:
            sent.append("audio")

        async def send_marker(self, id: int) -> None:
            sent.append("marker")

    asyncio.run(dictation_route._flush(FakeSTT()))  # type: ignore[arg-type]
    marker = sent.index("marker")
    assert marker * 0.08 >= 1.6
    assert (len(sent) - marker - 1) * 0.08 >= FakeSTT.delay_sec


# --- TASK-3252: dictation gets the name-aware re-read before cleanup --------


def test_long_dictation_is_kept_whole(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(stt_final_pass, "configured", lambda: True)
    clip = dictation_route.DictationClip()
    for _ in range(90):
        clip.add(np.ones(24000, np.float32))
    assert clip.seconds == 90
    assert clip.audio_between(0.0, 90.0).size == 90 * 24000
    assert clip.audio_between(88.5, 95.0).size == 36000
    monkeypatch.setattr(stt_final_pass, "configured", lambda: False)
    off = dictation_route.DictationClip()
    off.add(np.ones(10, np.float32))
    assert off.audio_between(0.0, 1.0).size == 0


def test_done_text_is_reread_then_cleaned(monkeypatch: pytest.MonkeyPatch) -> None:
    seen: list[tuple[float, str, str]] = []

    async def reread(
        ahead: stt_final_pass.ReadAhead,
        raw: str,
        *,
        source: str,
        end_sec: float,
        word_secs: list[float],
        timeout_sec: float = 2.0,
    ) -> str:
        seen.append((end_sec, raw, source))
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
    assert seen == [(0.2, "use babel", "dictation")]

    async def keep(ahead: object, raw: str, **_: object) -> None:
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
