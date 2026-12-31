"""TASK-5040: a caller far under their own loudest moment is still heard."""

from typing import Any
from unittest.mock import AsyncMock

import numpy as np
import pytest

from bawthub.handler import BawtHubHandler
from bawthub.speaker_level_gate import SpeakerLevelGate
from tests.call_harness import voice_call

VEC, SIMILAR, OTHER = np.eye(3)
SCORE = "bawthub.voice_filter.VoiceFilter._score_audio"


def _gate(*levels: tuple[float, float, float]) -> SpeakerLevelGate:
    """A gate that heard a -5.8 dB first word, then (from, to, dB) stretches."""
    gate = SpeakerLevelGate(margin_db=15)
    for at in np.arange(0.0, 20.0, 0.08):
        db = next((d for a, b, d in levels if a <= at < b), -70.0)
        db = -5.8 if at < 1 else db
        gate.add_frame(float(at), np.full(1920, 10 ** (db / 20), dtype=np.float32))
    assert gate.accept_word(0.5)
    return gate


def _match(gate: SpeakerLevelGate, sec: float, clear: bool = True) -> bool:
    return gate.matched_caller(sec, (sec - 1, sec + 1), clear)


def test_two_clear_matches_bring_a_quieter_caller_back() -> None:
    gate = _gate((3, 20, -36))
    assert not gate.accept_word(5.0)
    assert not _match(gate, 5.0)
    assert not _match(gate, 5.4), "the same second of sound says nothing new"
    assert _match(gate, 6.2)
    assert gate.accept_word(6.2) and gate.accept_word(6.6)
    assert gate.reference_db == pytest.approx(-36, abs=0.1)


def test_a_similar_voice_does_not_lower_the_cutoff() -> None:
    gate = _gate((3, 20, -36))
    assert not any(_match(gate, s, clear=False) for s in (5.0, 6.5, 8.0))
    # One match now and then, or with a clearly different voice in between.
    assert not any(_match(gate, s) for s in (9.0, 14.0))
    gate.heard_someone_else()
    assert not _match(gate, 15.5)


def test_the_callers_own_loud_voice_nearby_does_not_vouch_for_a_tv() -> None:
    gate = _gate((3, 4, -36), (4, 4.5, -6), (4.5, 5.5, -36), (5.5, 6, -6))
    assert not any(_match(gate, s) for s in (3.5, 5.0, 6.5))


async def _loud_then(call: Any, quiet: str) -> list[str]:
    """A loud message, then a quiet one; every message the bot got."""
    call.bots.replies.append(503)  # no reply plays over the quiet words
    call.say("hello.")
    await call.until(lambda: call.bots.heard, "loud first message")
    call.rest(3)
    call.say(quiet, far=True)
    await call.until(lambda: len(call.bots.heard) > 1, "quiet message")
    return call.bots.heard


@pytest.mark.asyncio
async def test_the_whole_quiet_sentence_is_sent(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(SCORE, AsyncMock(return_value=(0.9, VEC)))
    quiet = "don't send it to anyone until they have said yes."
    async with voice_call(monkeypatch, review_seconds=0) as call:
        assert await _loud_then(call, quiet) == ["hello.", quiet]


@pytest.mark.asyncio
@pytest.mark.parametrize("score", [None, 0.4, 0.1])
async def test_a_quiet_voice_not_clearly_the_callers_is_still_ignored(
    monkeypatch: pytest.MonkeyPatch, score: float | None
) -> None:
    scored: Any = [(0.9, VEC)]
    # The call's own voiceprint would match any fixed vector, so it differs.

    async def judge(*_: Any) -> Any:
        return scored[0]

    monkeypatch.setattr(SCORE, judge)
    async with voice_call(monkeypatch, review_seconds=0) as call:
        call.say("hello.")
        await call.until(lambda: call.bots.heard, "loud first message")
        scored[0] = None if score is None else (score, OTHER)
        call.rest(3)
        call.say("breaking news from the city tonight.", far=True)
        call.rest(4)
        await call.until(lambda: not call.unsaid_frames(), "tv finished")
        assert call.bots.heard == ["hello."]


@pytest.mark.asyncio
@pytest.mark.parametrize("first, kept", [(0.4, ""), (0.9, "don't ")])
async def test_another_voice_leaves_only_clear_words_to_put_back(
    monkeypatch: pytest.MonkeyPatch, first: float, kept: str
) -> None:
    # The quiet message's first two words; the second is in another voice.
    ahead = [(first, VEC if kept else SIMILAR), (0.1, OTHER)]
    given: dict[float, Any] = {}

    async def judge(_: Any, start: float, end: float) -> Any:
        if start > 2 and start not in given:
            given[start] = ahead.pop(0) if ahead else (0.9, VEC)
        return given.get(start, (0.9, VEC))

    monkeypatch.setattr(SCORE, judge)
    async with voice_call(monkeypatch, review_seconds=0) as call:
        heard = await _loud_then(call, "don't news send it over to them now.")
        assert heard == ["hello.", f"{kept}send it over to them now."]


@pytest.mark.asyncio
async def test_words_put_back_keep_their_own_times(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    times: list[float] = []
    set_phase = BawtHubHandler.set_phase

    async def note(self: BawtHubHandler, *args: Any, **kwargs: Any) -> Any:
        if len(self.turn_word_secs) > len(times):
            times[:] = self.turn_word_secs
        return await set_phase(self, *args, **kwargs)

    monkeypatch.setattr(BawtHubHandler, "set_phase", note)
    monkeypatch.setattr(SCORE, AsyncMock(return_value=(0.9, VEC)))
    async with voice_call(monkeypatch, review_seconds=0) as call:
        await _loud_then(call, "don't send it to anyone until they say.")
        shown = [
            e["start_time"]
            for e in call.events
            if e["type"].endswith("input_audio_transcription.delta") and e["delta"]
        ][1:]
    for secs in (shown, times):
        assert len(secs) == 8
        assert secs == sorted(set(secs)), "one time per word, in order"
