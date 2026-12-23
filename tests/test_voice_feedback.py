"""Status speech is finite, turn-local, and never mixed into the real reply."""

import asyncio
from collections.abc import AsyncGenerator, AsyncIterator
from types import SimpleNamespace
from typing import Any
from unittest.mock import AsyncMock, Mock

import pytest

import bawthub.handler as handler_mod
import bawthub.openai_realtime_api_events as ora
import bawthub.tts.utterance as utterance_mod
from bawthub.constants import SAMPLE_RATE
from bawthub.handler import BawtHubHandler
from bawthub.tts.base_provider import TTSAudioChunk, TTSMessage, TTSWordTiming
from bawthub.tts.feedback import TurnFeedback


def _chunk(value: float = 0.1) -> TTSAudioChunk:
    return TTSAudioChunk(pcm=[value], sample_rate=SAMPLE_RATE)


async def _settled(feedback: TurnFeedback) -> None:
    task = feedback._task  # pyright: ignore[reportPrivateUsage]
    assert task is not None
    await asyncio.wait_for(asyncio.shield(task), timeout=1)


@pytest.mark.asyncio
async def test_fast_answer_cancels_grace_without_opening_a_notice_session() -> None:
    stream = Mock()
    feedback = TurnFeedback(stream, AsyncMock(), AsyncMock(), lambda: True)
    feedback.start()
    await feedback.before_answer()
    stream.assert_not_called()
    assert feedback.answer_ready.is_set()
    await feedback.close()


@pytest.mark.asyncio
async def test_answer_before_first_pcm_closes_unheard_notice() -> None:
    entered, closed = asyncio.Event(), asyncio.Event()

    async def stream(_text: str) -> AsyncGenerator[TTSMessage, None]:
        try:
            entered.set()
            await asyncio.Event().wait()
            yield _chunk()
        finally:
            closed.set()

    emit, notice = AsyncMock(), AsyncMock()
    feedback = TurnFeedback(stream, emit, notice, lambda: True)
    feedback.start()
    await feedback.tool_started("tool-one")
    await entered.wait()
    await feedback.before_answer()
    assert closed.is_set()
    emit.assert_not_awaited()
    notice.assert_not_awaited()
    assert feedback.answer_ready.is_set()


@pytest.mark.asyncio
async def test_started_notice_finishes_before_answer_is_allowed() -> None:
    first_pcm, finish = asyncio.Event(), asyncio.Event()
    order: list[str] = []

    async def stream(_text: str) -> AsyncGenerator[TTSMessage, None]:
        yield TTSWordTiming(text="Never transcript filler", start_s=0, stop_s=1)
        yield _chunk()
        await finish.wait()
        yield _chunk(0.2)

    async def emit(_chunk: TTSAudioChunk) -> None:
        order.append("notice-pcm")
        first_pcm.set()

    feedback = TurnFeedback(stream, emit, AsyncMock(), lambda: True)
    feedback.start()
    await feedback.tool_started("tool-one")
    await first_pcm.wait()
    answer = asyncio.create_task(feedback.before_answer())
    await asyncio.sleep(0)
    assert not feedback.answer_ready.is_set()
    finish.set()
    await answer
    order.append("answer-pcm")
    assert order == ["notice-pcm", "notice-pcm", "answer-pcm"]
    assert feedback.answer_ready.is_set()


@pytest.mark.asyncio
@pytest.mark.parametrize("after_pcm", [False, True])
async def test_barge_in_closes_provider_before_or_after_pcm(after_pcm: bool) -> None:
    entered, closed = asyncio.Event(), asyncio.Event()

    async def stream(_text: str) -> AsyncGenerator[TTSMessage, None]:
        try:
            if after_pcm:
                yield _chunk()
            entered.set()
            await asyncio.Event().wait()
        finally:
            closed.set()

    emit = AsyncMock()
    feedback = TurnFeedback(stream, emit, AsyncMock(), lambda: True)
    feedback.start()
    await feedback.tool_started("tool-one")
    await entered.wait()
    await feedback.close()
    assert closed.is_set()
    assert emit.await_count == int(after_pcm)
    await feedback.tool_started("later-tool")
    assert feedback.answer_ready.is_set()


@pytest.mark.asyncio
@pytest.mark.parametrize("after_pcm", [False, True])
async def test_notice_timeout_cannot_hold_answer_gate(after_pcm: bool) -> None:
    closed = asyncio.Event()

    async def stream(_text: str) -> AsyncGenerator[TTSMessage, None]:
        try:
            if after_pcm:
                yield _chunk()
            await asyncio.Event().wait()
            yield _chunk()
        finally:
            closed.set()

    feedback = TurnFeedback(
        stream, AsyncMock(), AsyncMock(), lambda: True, utterance_timeout=0
    )
    feedback.start()
    await feedback.tool_started("tool-one")
    await _settled(feedback)
    assert closed.is_set()
    await feedback.before_answer()
    assert feedback.answer_ready.is_set()


@pytest.mark.asyncio
async def test_first_token_grace_alone_triggers_acknowledgement() -> None:
    phrases: list[str] = []

    async def stream(text: str) -> AsyncGenerator[TTSMessage, None]:
        phrases.append(text)
        yield TTSAudioChunk(pcm=[], sample_rate=SAMPLE_RATE)
        yield _chunk()

    emit, notice = AsyncMock(), AsyncMock()
    feedback = TurnFeedback(stream, emit, notice, lambda: True, grace_seconds=0)
    feedback.start()
    await _settled(feedback)
    assert phrases == ["One moment."]
    emit.assert_awaited_once()
    notice.assert_awaited_once_with("One moment.", "acknowledgement")
    await feedback.close()


@pytest.mark.asyncio
async def test_no_acknowledgement_on_consecutive_prompts_with_or_without_tools() -> (
    None
):
    # TASK-2504: no "One moment." after every submitted prompt.
    phrases: list[str] = []
    now = [0.0]

    async def stream(text: str) -> AsyncGenerator[TTSMessage, None]:
        phrases.append(text)
        yield _chunk()

    for with_tool in (False, True, False):
        feedback = TurnFeedback(
            stream,
            AsyncMock(),
            AsyncMock(),
            lambda: True,
            acknowledge=False,
            clock=lambda: now[0],
        )
        feedback.start()
        await asyncio.sleep(0.05)
        if with_tool:
            await feedback.tool_started("quick-tool")
        await feedback.before_answer()
        assert feedback.answer_ready.is_set()
        await feedback.close()
    assert phrases == []


@pytest.mark.asyncio
async def test_no_acknowledgement_still_reports_a_long_running_tool() -> None:
    phrases: list[str] = []
    now = [0.0]

    async def stream(text: str) -> AsyncGenerator[TTSMessage, None]:
        phrases.append(text)
        yield _chunk()

    feedback = TurnFeedback(
        stream,
        AsyncMock(),
        AsyncMock(),
        lambda: True,
        acknowledge=False,
        clock=lambda: now[0],
    )
    feedback.start()
    await feedback.tool_started("early")
    assert feedback._task is None  # pyright: ignore[reportPrivateUsage]
    now[0] = 6.0
    await feedback.tool_started("late")
    await _settled(feedback)
    assert phrases == ["Still working on that."]
    await feedback.close()


@pytest.mark.asyncio
async def test_provider_failure_is_optional_and_logs_no_provider_details(
    caplog: pytest.LogCaptureFixture,
) -> None:
    async def stream(_text: str) -> AsyncGenerator[TTSMessage, None]:
        raise RuntimeError("private provider request details")
        yield _chunk()

    feedback = TurnFeedback(stream, AsyncMock(), AsyncMock(), lambda: True)
    feedback.start()
    await feedback.tool_started("tool-one")
    await _settled(feedback)
    await feedback.before_answer()
    assert feedback.answer_ready.is_set()
    assert "RuntimeError" in caplog.text
    assert "private provider" not in caplog.text


@pytest.mark.asyncio
async def test_tool_events_coalesce_and_progress_stops_with_answer() -> None:
    now = [0.0]
    phrases: list[str] = []

    async def stream(text: str) -> AsyncGenerator[TTSMessage, None]:
        phrases.append(text)
        yield _chunk()

    feedback = TurnFeedback(
        stream, AsyncMock(), AsyncMock(), lambda: True, clock=lambda: now[0]
    )
    feedback.start()
    await feedback.tool_started("tool-one")
    await feedback.tool_started("tool-two")
    await _settled(feedback)
    await feedback.tool_started("tool-three")
    assert phrases == ["One moment."]
    now[0] = 6.0
    await feedback.tool_started("tool-four")
    await feedback.tool_started("tool-five")
    await _settled(feedback)
    assert phrases == ["One moment.", "Still working on that."]
    await feedback.before_answer()
    now[0] = 20.0
    await feedback.tool_started("late-tool")
    assert len(phrases) == 2


@pytest.mark.asyncio
async def test_queue_replacement_drops_late_pcm_and_notice() -> None:
    entered, release, closed = asyncio.Event(), asyncio.Event(), asyncio.Event()
    current = [True]

    async def stream(_text: str) -> AsyncGenerator[TTSMessage, None]:
        try:
            entered.set()
            await release.wait()
            yield _chunk()
        finally:
            closed.set()

    emit, notice = AsyncMock(), AsyncMock()
    feedback = TurnFeedback(stream, emit, notice, lambda: current[0])
    feedback.start()
    await feedback.tool_started("tool-one")
    await entered.wait()
    current[0] = False
    release.set()
    await _settled(feedback)
    emit.assert_not_awaited()
    notice.assert_not_awaited()
    assert closed.is_set()
    await feedback.close()


@pytest.mark.asyncio
async def test_disabled_tts_does_not_resolve_or_start_feedback(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    handler = BawtHubHandler()
    handler.tts_mode = False
    registry = Mock()
    monkeypatch.setattr(handler_mod, "get_registry", registry)
    assert await handler.start_up_tts(0, feedback=True) is None
    registry.assert_not_called()
    assert handler._turn_feedback is None  # pyright: ignore[reportPrivateUsage]


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "update",
    [
        {"voice": "other-voice"},
        {"session_id": "other-session"},
        {"tts_mode": False},
    ],
)
async def test_session_change_cancels_feedback_before_replacing_scope(
    monkeypatch: pytest.MonkeyPatch, update: dict[str, Any]
) -> None:
    handler = BawtHubHandler()
    handler.recorder = None
    handler.tts_voice = "fixture-voice"
    handler.session_id = "fixture-session"
    handler.chatbot.chat_history = [{"role": "assistant", "content": ""}]
    monkeypatch.setattr(handler.chatbot, "conversation_state", lambda: "bot_speaking")
    entered, closed = asyncio.Event(), asyncio.Event()
    original_queue = handler.output_queue

    async def stream(_text: str) -> AsyncGenerator[TTSMessage, None]:
        try:
            entered.set()
            await asyncio.Event().wait()
            yield _chunk()
        finally:
            closed.set()

    emit = AsyncMock()
    feedback = TurnFeedback(stream, emit, AsyncMock(), lambda: True)
    handler._turn_feedback = feedback  # pyright: ignore[reportPrivateUsage]
    feedback.start()
    await feedback.tool_started("tool-one")
    await entered.wait()
    await handler.update_session(ora.SessionConfig(allow_recording=False, **update))
    assert closed.is_set()
    assert handler.output_queue is not original_queue
    assert handler._turn_feedback is None  # pyright: ignore[reportPrivateUsage]
    emit.assert_not_awaited()


@pytest.mark.asyncio
async def test_disconnect_cleanup_closes_feedback() -> None:
    handler = BawtHubHandler()
    handler.recorder = None
    entered, closed = asyncio.Event(), asyncio.Event()

    async def stream(_text: str) -> AsyncGenerator[TTSMessage, None]:
        try:
            entered.set()
            await asyncio.Event().wait()
            yield _chunk()
        finally:
            closed.set()

    feedback = TurnFeedback(stream, AsyncMock(), AsyncMock(), lambda: True)
    handler._turn_feedback = feedback  # pyright: ignore[reportPrivateUsage]
    feedback.start()
    await feedback.tool_started("tool-one")
    await entered.wait()
    await handler.cleanup()
    assert closed.is_set()
    assert handler._turn_feedback is None  # pyright: ignore[reportPrivateUsage]


@pytest.mark.asyncio
async def test_submitted_prompt_with_tool_speaks_only_the_answer(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    handler = BawtHubHandler()
    handler.recorder = None
    handler.tts_voice = "fixture-voice"
    handler.chatbot.chat_history = [{"role": "user", "content": "Help."}]
    feedback_audio = asyncio.Event()
    answer_done = asyncio.Event()
    order: list[str] = []
    sent: list[str] = []

    class Session:
        async def __aenter__(self) -> "Session":
            order.append("answer-session")
            return self

        async def __aexit__(self, *_args: Any) -> None:
            pass

        async def send(self, text: str) -> None:
            sent.append(text)

        async def send_eos(self) -> None:
            answer_done.set()

    template = SimpleNamespace(
        provider_name="fixture",
        new_session=Mock(return_value=Session()),
    )
    select = AsyncMock(return_value=template)
    monkeypatch.setattr(
        handler_mod,
        "get_registry",
        lambda: SimpleNamespace(select_template=select, realtime_voice_id=lambda v: v),
    )

    async def stream(
        selected: Any, voice: str, text: str, **_kwargs: Any
    ) -> AsyncGenerator[TTSMessage, None]:
        assert selected is template
        assert voice == "fixture-voice"
        order.append(f"notice-session:{text}")
        yield TTSWordTiming(text=text, start_s=0, stop_s=1)
        yield _chunk()
        feedback_audio.set()

    monkeypatch.setattr(utterance_mod, "stream_engine_voice", stream)

    class LLM:
        user_message_id = "fixture-user-message"
        assistant_message_id = "fixture-assistant-message"
        spoken_question_id: str | None = None

        def __init__(self, **kwargs: Any) -> None:
            self.on_tool_start = kwargs["on_tool_start"]

        async def chat_completion(self, _messages: Any) -> AsyncIterator[str]:
            # TASK-2504: a quick tool on a submitted prompt stays silent.
            await self.on_tool_start("tool-one")
            yield "The actual answer."

    monkeypatch.setattr(handler_mod, "StatelessLLMStream", LLM)

    async def answer_loop(_tts: Any, _index: int) -> None:
        await answer_done.wait()

    monkeypatch.setattr(handler, "_tts_loop", answer_loop)
    async with handler.quest_manager:
        await handler._generate_response_task()  # pyright: ignore[reportPrivateUsage]
        await answer_done.wait()

    assert order == ["answer-session"]
    assert not feedback_audio.is_set()
    select.assert_awaited_once_with("fixture-voice")
    assert "".join(sent) == "The actual answer."
    assert all(
        "One moment." not in row["content"] for row in handler.chatbot.chat_history
    )
    events: list[Any] = []
    while not handler.output_queue.empty():
        events.append(handler.output_queue.get_nowait())
    notices = [event for event in events if isinstance(event, ora.BawtHubVoiceNotice)]
    assert notices == []
    assert not any(isinstance(event, ora.ResponseTextDelta) for event in events)


@pytest.fixture(autouse=True)
def empty_pcm_cache(monkeypatch: pytest.MonkeyPatch) -> None:
    from collections import OrderedDict

    import bawthub.tts.feedback as feedback_mod

    monkeypatch.setattr(feedback_mod, "_pcm_cache", OrderedDict())


@pytest.mark.asyncio
async def test_prewarmed_acknowledgement_replays_without_synthesis() -> None:
    from bawthub.tts.feedback import prewarm

    calls: list[str] = []

    async def stream(text: str) -> AsyncGenerator[TTSMessage, None]:
        calls.append(text)
        yield _chunk(0.1)
        yield _chunk(0.2)

    def key(text: str) -> tuple[str, str]:
        return ("voice-a", text)

    await prewarm(stream, key)
    assert calls == ["One moment."]

    emit, notice = AsyncMock(), AsyncMock()
    feedback = TurnFeedback(
        stream, emit, notice, lambda: True, grace_seconds=0, cache_key=key
    )
    feedback.start()
    await _settled(feedback)
    assert calls == ["One moment."]
    assert [c.args[0].pcm for c in emit.await_args_list] == [[0.1], [0.2]]
    notice.assert_awaited_once_with("One moment.", "acknowledgement")
    await feedback.before_answer()
    await feedback.close()


@pytest.mark.asyncio
async def test_interrupted_notice_is_not_cached() -> None:
    from bawthub.tts.feedback import cached_pcm

    current = [True]

    async def stream(_text: str) -> AsyncGenerator[TTSMessage, None]:
        yield _chunk(0.1)
        current[0] = False
        yield _chunk(0.2)

    def key(text: str) -> tuple[str, str]:
        return ("voice-b", text)

    feedback = TurnFeedback(
        stream,
        AsyncMock(),
        AsyncMock(),
        lambda: current[0],
        grace_seconds=0,
        cache_key=key,
    )
    feedback.start()
    await _settled(feedback)
    assert cached_pcm(key("One moment.")) is None
    await feedback.close()


@pytest.mark.asyncio
async def test_completed_notice_fills_cache_for_next_turn() -> None:
    from bawthub.tts.feedback import cached_pcm

    async def stream(_text: str) -> AsyncGenerator[TTSMessage, None]:
        yield _chunk(0.3)

    def key(text: str) -> tuple[str, str]:
        return ("voice-c", text)

    feedback = TurnFeedback(
        stream, AsyncMock(), AsyncMock(), lambda: True, grace_seconds=0, cache_key=key
    )
    feedback.start()
    await _settled(feedback)
    cached = cached_pcm(key("One moment."))
    assert cached is not None and [c.pcm for c in cached] == [[0.3]]
    await feedback.close()


@pytest.fixture
def memory_tts_store():
    from bawthub.tts.settings import store as store_mod

    store = store_mod.TtsSettingsStore(store_mod.MemoryRepository())
    store_mod.set_store(store)
    yield store
    store_mod.set_store(None)


def test_cache_key_changes_with_settings_and_voice_style(memory_tts_store: Any) -> None:
    from bawthub.tts.settings.models import VoiceUpsert

    template = SimpleNamespace(provider_name="azure")
    key = handler_mod._feedback_cache_key(template, "fixture-voice")  # pyright: ignore[reportPrivateUsage, reportArgumentType]
    before = key("One moment.")
    assert key("One moment.") == before
    memory_tts_store.patch_settings("azure", {"default_rate": "+20%"})
    after_rate = key("One moment.")
    assert after_rate != before
    memory_tts_store.put_voice(
        "azure",
        "fixture-voice",
        VoiceUpsert(name="Fixture", config={"style": "cheerful"}),
    )
    assert key("One moment.") != after_rate


def test_cache_key_changes_with_a_moshi_voice_speed(memory_tts_store: Any) -> None:
    from bawthub.tts.settings.models import VoiceUpsert

    template = SimpleNamespace(provider_name="moshi")
    # Calls speak a Moshi voice by its file path, not its saved ID.
    key = handler_mod._feedback_cache_key(template, "a/deep.wav")  # pyright: ignore[reportPrivateUsage, reportArgumentType]
    config = {"path_on_server": "a/deep.wav"}
    memory_tts_store.put_voice("moshi", "deep", VoiceUpsert(config=config))
    before = key("One moment.")
    memory_tts_store.put_voice(
        "moshi", "deep", VoiceUpsert(config={**config, "speed": 1.25})
    )
    assert key("One moment.") != before


def test_same_name_template_swap_misses_cache(memory_tts_store: Any) -> None:
    old = SimpleNamespace(provider_name="azure")
    new = SimpleNamespace(provider_name="azure")
    old_key = handler_mod._feedback_cache_key(old, "v")("One moment.")  # pyright: ignore[reportPrivateUsage, reportArgumentType]
    new_key = handler_mod._feedback_cache_key(new, "v")("One moment.")  # pyright: ignore[reportPrivateUsage, reportArgumentType]
    assert old_key != new_key
    assert handler_mod._feedback_cache_key(old, "v")("One moment.") == old_key  # pyright: ignore[reportPrivateUsage, reportArgumentType]


@pytest.mark.asyncio
async def test_prewarm_follows_voice_change_and_tts_toggle(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    handler = BawtHubHandler()
    handler.tts_mode = True
    started: list[str] = []
    cancelled: list[str] = []

    async def warm(voice: str) -> None:
        started.append(voice)
        try:
            await asyncio.Event().wait()
        except asyncio.CancelledError:
            cancelled.append(voice)
            raise

    monkeypatch.setattr(handler, "_prewarm_feedback", warm)
    handler.tts_voice = "voice-a"
    handler._start_feedback_prewarm()  # pyright: ignore[reportPrivateUsage]
    await asyncio.sleep(0)
    handler._start_feedback_prewarm()  # pyright: ignore[reportPrivateUsage]
    await asyncio.sleep(0)
    assert started == ["voice-a"]

    handler.tts_voice = "voice-b"
    handler._start_feedback_prewarm()  # pyright: ignore[reportPrivateUsage]
    await asyncio.sleep(0)
    assert started == ["voice-a", "voice-b"] and cancelled == ["voice-a"]

    handler.tts_mode = False
    handler._start_feedback_prewarm()  # pyright: ignore[reportPrivateUsage]
    await asyncio.sleep(0)
    assert cancelled == ["voice-a", "voice-b"]
    assert handler._feedback_prewarm is None  # pyright: ignore[reportPrivateUsage]

    handler.tts_mode = True
    handler._start_feedback_prewarm()  # pyright: ignore[reportPrivateUsage]
    await asyncio.sleep(0)
    assert started[-1] == "voice-b"
    await handler.cleanup()
