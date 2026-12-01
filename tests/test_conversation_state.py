"""Explicit conversation-phase state machine (TASK-299).

The voice backend now emits its conversation phase to the client as a dedicated
`bawthub.conversation_state` event, with waiting_llm / streaming_text split out
so the UI can tell an LLM wait from a TTS wait. These tests pin _set_phase's
contract: it emits on change, is idempotent, and never drops a transition
(unexpected ones are logged but still applied so the audio path can't wedge).
"""

import asyncio
import logging

from pytest import LogCaptureFixture

import bawthub.openai_realtime_api_events as ora
from bawthub.handler import BawtHubHandler


class PhaseTestHandler(BawtHubHandler):
    async def set_phase(self, phase: ora.ConversationPhase) -> None:
        await self._set_phase(phase)

    async def voice_notice(self, text: str) -> None:
        await self._voice_notice(text)


def _drain(handler: PhaseTestHandler) -> list[str]:
    """Pop every queued conversation-state phase, in order."""
    phases = []
    while True:
        try:
            ev = handler.output_queue.get_nowait()
        except asyncio.QueueEmpty:
            break
        if isinstance(ev, ora.BawtHubConversationState):
            phases.append(ev.state)
    return phases


def test_voice_notice_is_a_distinct_local_service_event():
    async def run():
        handler = PhaseTestHandler()
        await handler.voice_notice("Busy; queued in chat.")
        event = handler.output_queue.get_nowait()
        assert isinstance(event, ora.BawtHubVoiceNotice)
        assert event.type == "bawthub.voice_notice"
        assert event.text == "Busy; queued in chat."
        assert handler.phase == "listening"

    asyncio.run(run())


def test_happy_path_emits_each_phase_once_in_order():
    async def run():
        h = PhaseTestHandler()
        assert h.phase == "listening"
        phases: list[ora.ConversationPhase] = [
            "captured",
            "waiting_llm",
            "streaming_text",
            "speaking_tts",
            "listening",
        ]
        for phase in phases:
            await h.set_phase(phase)
        assert h.phase == "listening"
        return _drain(h)

    assert asyncio.run(run()) == [
        "captured",
        "waiting_llm",
        "streaming_text",
        "speaking_tts",
        "listening",
    ]


def test_set_same_phase_is_a_noop():
    async def run():
        h = PhaseTestHandler()
        await h.set_phase("captured")
        before = _drain(h)  # consume the one real transition
        await h.set_phase("captured")  # no change
        await h.set_phase("captured")
        return before, _drain(h)

    before, after = asyncio.run(run())
    assert before == ["captured"]
    assert after == []  # repeated same-phase sets emit nothing


def test_interrupt_style_abort_from_speaking_to_listening():
    # waiting_llm/streaming_text/speaking_tts -> listening are all valid aborts.
    async def run():
        h = PhaseTestHandler()
        await h.set_phase("captured")
        await h.set_phase("waiting_llm")
        await h.set_phase("speaking_tts")
        await h.set_phase("listening")  # interrupt / turn end
        _drain(h)
        return h.phase

    assert asyncio.run(run()) == "listening"


def test_unexpected_transition_is_applied_but_warned(caplog: LogCaptureFixture):
    # An out-of-order transition must NOT be silently dropped (that would wedge
    # the UI) — it's applied and logged so the bug is visible.
    async def run():
        h = PhaseTestHandler()
        with caplog.at_level(logging.WARNING, logger="bawthub.handler"):
            await h.set_phase("speaking_tts")  # listening -> speaking_tts: unexpected
        return h.phase, _drain(h)

    phase, emitted = asyncio.run(run())
    assert phase == "speaking_tts"
    assert emitted == ["speaking_tts"]
    assert any(
        "Unexpected conversation phase transition" in r.message for r in caplog.records
    )
