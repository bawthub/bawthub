"""Detached chat-turn failures must end visibly without killing the next turn."""

import asyncio
import json
from collections.abc import AsyncIterator, Callable, Coroutine, Sequence
from typing import Any, Protocol, TypedDict, cast
from unittest.mock import AsyncMock

import pytest
import sphn

from bawthub.tts import chat_tts_driver as driver
from bawthub.tts.base_provider import TTSAudioChunk, TTSProviderError


@pytest.fixture(autouse=True)
def no_opening_hold(
    request: pytest.FixtureRequest, monkeypatch: pytest.MonkeyPatch
) -> None:
    # These tests pin per-delta provider input; the opening hold has its own test.
    if "opening_hold" not in request.node.name:
        monkeypatch.setattr(driver, "OPENING_HOLD_CHARS", 0)


class Session:
    def __init__(
        self, error: Exception | None = None, input_error: bool = False
    ) -> None:
        self.error = error
        self.input_error = input_error
        self.opened = False
        self.closed = False
        self.sent: list[str] = []
        self.eos = asyncio.Event()

    async def __aenter__(self) -> "Session":
        self.opened = True
        return self

    async def __aexit__(self, *_args: object) -> None:
        self.closed = True

    async def send(self, text: str) -> None:
        if self.input_error:
            assert self.error is not None
            raise self.error
        self.sent.append(text)

    async def send_eos(self) -> None:
        if self.input_error:
            assert self.error is not None
            raise self.error
        self.eos.set()

    def __aiter__(self) -> AsyncIterator[TTSAudioChunk]:
        return self.stream()

    async def stream(self) -> AsyncIterator[TTSAudioChunk]:
        await self.eos.wait()
        yield TTSAudioChunk(pcm=[0.1] * 4800, sample_rate=24000)
        if self.error is not None:
            raise self.error


class Template:
    def __init__(self, sessions: Sequence[Session]) -> None:
        self.sessions = iter(sessions)

    def new_session(self, **_kwargs: object) -> Session:
        return next(self.sessions)


class Turn(Protocol):
    async def cancel(self) -> None: ...


class Context(TypedDict):
    websocket: AsyncMock
    send_lock: asyncio.Lock
    template: Template
    engine_voice: str
    opus_writer: sphn.OpusStreamWriter
    seq_box: list[int]
    current: dict[str, Turn | None]
    cancel_current: Callable[[], Coroutine[Any, Any, None]]


# Exercise the module's internal event handler without disabling private-use
# checking for the rest of the test. Its parameters are supplied by Context.
handle_event = cast(
    Callable[..., Coroutine[Any, Any, None]], vars(driver)["_handle_event"]
)


def context(sessions: Sequence[Session]) -> Context:
    websocket = AsyncMock()
    current: dict[str, Turn | None] = {"synth": None}

    async def cancel() -> None:
        synth = current["synth"]
        current["synth"] = None
        if synth is not None:
            await synth.cancel()

    return Context(
        websocket=websocket,
        send_lock=asyncio.Lock(),
        template=Template(sessions),
        engine_voice="melina",
        opus_writer=sphn.OpusStreamWriter(24000),
        seq_box=[0],
        current=current,
        cancel_current=cancel,
    )


def messages(ctx: Context) -> list[dict[str, Any]]:
    return [json.loads(c.args[0]) for c in ctx["websocket"].send_text.call_args_list]


async def wait_for_turn_end(ctx: Context) -> None:
    async def turn_ended() -> None:
        while ctx["current"]["synth"] is not None:
            await asyncio.sleep(0)

    await asyncio.wait_for(turn_ended(), 2)


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "error,expected",
    [
        (
            TTSProviderError("Pocket is busy. Retry shortly."),
            "Pocket is busy. Retry shortly.",
        ),
        (RuntimeError("secret-token/internal-host"), "Speech generation failed."),
        (
            ExceptionGroup(
                "mixed",
                [TTSProviderError("Pocket stream failed."), RuntimeError("private")],
            ),
            "Pocket stream failed.",
        ),
    ],
)
async def test_partial_stream_failure_is_terminal_and_next_turn_recovers(
    error: Exception, expected: str
) -> None:
    first, second = Session(error), Session()
    ctx = context([first, second])
    for turn_id in ("bad", "next"):
        await handle_event({"_type": "turn_start", "turn_id": turn_id}, **ctx)
        assert ctx["current"]["synth"] is not None
        await handle_event(
            {"_type": "text_delta", "turn_id": turn_id, "delta": "Hello."}, **ctx
        )
        await handle_event(
            {"_type": "turn_complete", "turn_id": turn_id, "status": "ok"}, **ctx
        )
        await wait_for_turn_end(ctx)
        assert ctx["current"]["synth"] is None
    result = messages(ctx)
    assert any(m["type"] == "audio" and m["turn_id"] == "bad" for m in result)
    errors = [m for m in result if m["type"] == "error"]
    assert len(errors) == 1 and expected in errors[0]["message"]
    assert "secret-token" not in str(result) and "private" not in str(result)
    assert not any(m["type"] == "done" and m["turn_id"] == "bad" for m in result)
    assert any(m["type"] == "done" and m["turn_id"] == "next" for m in result)
    assert first.closed and second.closed


@pytest.mark.asyncio
@pytest.mark.parametrize("event_type", ["text_delta", "tts_delta", "turn_complete"])
@pytest.mark.parametrize("drain_started", [False, True])
async def test_input_failure_reports_once_and_cleans_up(
    event_type: str, drain_started: bool, monkeypatch: pytest.MonkeyPatch
) -> None:
    session = Session(TTSProviderError("Pocket input rejected."), input_error=True)
    ctx = context([session])
    await handle_event(
        {
            "_type": "turn_start",
            "turn_id": "bad",
            "tts_scrubbed": event_type == "tts_delta",
        },
        **ctx,
    )
    if drain_started:
        await asyncio.sleep(0)
    if event_type == "turn_complete":
        # A short reply is still held back, so the end of the turn sends it.
        monkeypatch.setattr(driver, "OPENING_HOLD_CHARS", 40)
        await handle_event(
            {"_type": "text_delta", "turn_id": "bad", "delta": "Hello."}, **ctx
        )
    await handle_event(
        {"_type": event_type, "turn_id": "bad", "delta": "Hello.", "status": "ok"},
        **ctx,
    )
    assert session.closed
    assert ctx["current"]["synth"] is None
    assert len([m for m in messages(ctx) if m["type"] == "error"]) == 1
    assert not any(m["type"] == "done" for m in messages(ctx))


@pytest.mark.asyncio
async def test_scrubbed_turn_never_sends_raw_markdown_to_provider() -> None:
    session = Session()
    ctx = context([session])
    await handle_event(
        {"_type": "turn_start", "turn_id": "clean", "tts_scrubbed": True}, **ctx
    )
    await handle_event(
        {"_type": "text_delta", "turn_id": "clean", "delta": "## **Hello**\n\n"}, **ctx
    )
    await handle_event(
        {"_type": "tts_delta", "turn_id": "clean", "delta": "Hello\n"}, **ctx
    )
    await handle_event(
        {
            "_type": "text_delta",
            "turn_id": "clean",
            "delta": "[world](https://example.com)",
        },
        **ctx,
    )
    await handle_event(
        {"_type": "tts_delta", "turn_id": "clean", "delta": "world"}, **ctx
    )
    await handle_event(
        {"_type": "turn_complete", "turn_id": "clean", "status": "completed"}, **ctx
    )
    assert session.sent == ["Hello\n", "world"]
    await wait_for_turn_end(ctx)


@pytest.mark.asyncio
async def test_question_form_is_spoken_between_reply_blocks() -> None:
    # TASK-3251: the form is read aloud; the reply's scrubbed stream and its
    # terminal repair still line up around it.
    session = Session()
    ctx = context([session])
    await handle_event(
        {"_type": "turn_start", "turn_id": "ask", "tts_scrubbed": True}, **ctx
    )
    await handle_event(
        {"_type": "tts_delta", "turn_id": "ask", "delta": "One thing."}, **ctx
    )
    await handle_event(
        {
            "_type": "tool_await_result",
            "turn_id": "ask",
            "tool_name": "AskUserQuestion",
            "arguments": {
                "questions": [
                    {
                        "question": "Ship it",
                        "options": [{"label": "Yes"}, {"label": "No"}],
                    }
                ]
            },
        },
        **ctx,
    )
    await handle_event(
        {
            "_type": "tool_await_result",
            "turn_id": "ask",
            "tool_name": "Other",
            "arguments": {},
        },
        **ctx,
    )
    await handle_event(
        {
            "_type": "turn_complete",
            "turn_id": "ask",
            "status": "completed",
            "tts_text": "One thing. Done.",
        },
        **ctx,
    )
    assert session.sent == [
        "One thing.",
        " Question: Ship it. Options: one, Yes; two, No. ",
        " Done.",
    ]
    await wait_for_turn_end(ctx)


@pytest.mark.asyncio
async def test_status_turn_is_never_spoken() -> None:
    # TASK-2950: a bare /new's reset receipt arrives with speak=false.
    session = Session()
    ctx = context([session])
    for event in (
        {
            "_type": "turn_start",
            "turn_id": "reset",
            "tts_scrubbed": True,
            "speak": False,
        },
        {"_type": "tts_delta", "turn_id": "reset", "delta": "Session reset."},
        {
            "_type": "turn_complete",
            "turn_id": "reset",
            "status": "completed",
            "tts_text": "Session reset.",
        },
    ):
        await handle_event(event, **ctx)
    assert session.sent == []
    assert ctx["current"]["synth"] is None
    assert messages(ctx) == []


@pytest.mark.asyncio
async def test_call_started_turn_is_left_to_the_call() -> None:
    # TASK-2964: chat voice never speaks a turn a call started (the call
    # speaks that one), even after the call's socket is gone.
    from bawthub.tts.call_turns import mark_call_turn

    mark_call_turn("call-user-msg")
    session = Session()
    ctx = context([session])
    for event in (
        {
            "_type": "turn_start",
            "turn_id": "call",
            "tts_scrubbed": True,
            "trigger_message_id": "call-user-msg",
        },
        {"_type": "tts_delta", "turn_id": "call", "delta": "Spoken by the call."},
        {"_type": "turn_complete", "turn_id": "call", "status": "completed"},
    ):
        await handle_event(event, **ctx)
    assert session.sent == []
    assert ctx["current"]["synth"] is None

    delivery = Session()
    ctx = context([delivery])
    for event in (
        {
            "_type": "turn_start",
            "turn_id": "relay",
            "tts_scrubbed": True,
            "trigger_message_id": "delivery-msg",
        },
        {"_type": "tts_delta", "turn_id": "relay", "delta": "From a delivery."},
        {"_type": "turn_complete", "turn_id": "relay", "status": "completed"},
    ):
        await handle_event(event, **ctx)
    assert delivery.sent == ["From a delivery."]
    await wait_for_turn_end(ctx)


@pytest.mark.asyncio
async def test_open_call_silences_every_other_turn_for_that_user() -> None:
    # TASK-3241: a bot delivery's reply read aloud during a call talked over
    # the call's own reply. While the user has a call open, the call is the
    # only speaker; another user's call changes nothing.
    import asyncio as _asyncio

    from bawthub.voice_sessions import voice_sessions

    def relay(turn_id: str) -> tuple[dict[str, Any], ...]:
        return (
            {
                "_type": "turn_start",
                "turn_id": turn_id,
                "tts_scrubbed": True,
                "trigger_message_id": f"{turn_id}-msg",
            },
            {"_type": "tts_delta", "turn_id": turn_id, "delta": "From a delivery."},
            {
                "_type": "turn_complete",
                "turn_id": turn_id,
                "status": "completed",
                "tts_text": "From a delivery.",
            },
        )

    connection_id = voice_sessions.connect(_asyncio.current_task())  # type: ignore[arg-type]
    try:
        voice_sessions.admit(connection_id, "helper-bot", "caller")
        # TASK-3473: the call speaks the delivery itself, once, after its reply.
        handed: list[str] = []
        voice_sessions.set_speaker(connection_id, lambda text, *_: handed.append(text))
        silent = Session()
        ctx = context([silent])
        second = context([Session()])
        for event in relay("during-call"):
            await handle_event(event, **ctx, bot_id="helper-bot", user_id="caller")
            await handle_event(event, **second, bot_id="helper-bot", user_id="caller")
        assert silent.sent == []
        assert ctx["current"]["synth"] is None
        assert handed == ["From a delivery."]

        other = Session()
        ctx = context([other])
        for event in relay("other-user"):
            await handle_event(
                event, **ctx, bot_id="helper-bot", user_id="someone-else"
            )
        assert other.sent == ["From a delivery."]
        await wait_for_turn_end(ctx)
    finally:
        voice_sessions.disconnect(connection_id)

    after = Session()
    ctx = context([after])
    for event in relay("after-call"):
        await handle_event(event, **ctx, bot_id="helper-bot", user_id="caller")
    assert after.sent == ["From a delivery."]
    await wait_for_turn_end(ctx)


@pytest.mark.asyncio
async def test_call_handoff_carries_when_the_reply_began() -> None:
    # TASK-3792: the call orders replies by when their turns began, and a
    # message typed during the call counts as a newer turn.
    from bawthub.tts.call_turns import is_out_of_order
    from bawthub.voice_sessions import voice_sessions

    connection_id = voice_sessions.connect(asyncio.current_task())  # type: ignore[arg-type]
    try:
        voice_sessions.admit(connection_id, "helper-bot", "typing-caller")
        handed: list[tuple[str, float]] = []
        voice_sessions.set_speaker(
            connection_id, lambda text, at, _turn: handed.append((text, at))
        )
        ctx = context([])
        for turn_id, ts, kind in (("relay", 100.0, "bot"), ("typed", 200.0, "user")):
            for event in (
                {
                    "_type": "turn_start",
                    "turn_id": turn_id,
                    "ts": ts,
                    "trigger_message_id": f"{turn_id}-msg",
                    "author": {"entity_type": kind, "entity_id": "x"},
                },
                {
                    "_type": "turn_complete",
                    "turn_id": turn_id,
                    "ts": ts + 50,
                    "status": "completed",
                    "tts_text": turn_id,
                },
            ):
                await handle_event(
                    event, **ctx, bot_id="helper-bot", user_id="typing-caller"
                )
            assert not is_out_of_order("typing-caller", "helper-bot", ts)
        assert handed == [("relay", 100.0), ("typed", 200.0)]
        assert is_out_of_order("typing-caller", "helper-bot", 100.0)
    finally:
        voice_sessions.disconnect(connection_id)


@pytest.mark.asyncio
async def test_call_opening_mid_reply_stops_it_at_the_next_event() -> None:
    # TASK-3241 review: a reply that started before the call opened must not
    # keep feeding the provider or sending audio once the call is admitted.
    from bawthub.voice_sessions import voice_sessions

    session = Session()
    ctx = context([session])
    await handle_event(
        {"_type": "turn_start", "turn_id": "early", "tts_scrubbed": True},
        **ctx,
        bot_id="helper-bot",
        user_id="caller",
    )
    await handle_event(
        {"_type": "tts_delta", "turn_id": "early", "delta": "In time. "},
        **ctx,
        bot_id="helper-bot",
        user_id="caller",
    )
    assert ctx["current"]["synth"] is not None
    connection_id = voice_sessions.connect(asyncio.current_task())  # type: ignore[arg-type]
    try:
        voice_sessions.admit(connection_id, "helper-bot", "caller")
        for event in (
            {"_type": "tts_delta", "turn_id": "early", "delta": "Too late."},
            {"_type": "turn_complete", "turn_id": "early", "status": "completed"},
        ):
            await handle_event(event, **ctx, bot_id="helper-bot", user_id="caller")
        assert session.sent == ["In time. "]
        assert ctx["current"]["synth"] is None
        assert session.closed
        ctx["websocket"].send_bytes.assert_not_called()
    finally:
        voice_sessions.disconnect(connection_id)


class EndlessPlayout(Session):
    """A reply whose text is complete but whose audio is still playing."""

    async def stream(self) -> AsyncIterator[TTSAudioChunk]:
        await self.eos.wait()
        yield TTSAudioChunk(pcm=[0.1] * 4800, sample_rate=24000)
        await asyncio.Event().wait()
        yield TTSAudioChunk(pcm=[0.1] * 4800, sample_rate=24000)  # pragma: no cover


@pytest.mark.asyncio
async def test_call_opening_stops_a_reply_still_playing_out() -> None:
    # TASK-3241 review: no further events arrive for a reply whose text is
    # complete, so admission itself must stop its playout.
    from bawthub.voice_sessions import voice_sessions

    stop_on_call_open = cast(
        Callable[..., Callable[[], None]], vars(driver)["_stop_on_call_open"]
    )
    session = EndlessPlayout()
    ctx = context([session])
    unsubscribe = stop_on_call_open("caller", ctx["current"], ctx["cancel_current"])
    for event in (
        {"_type": "turn_start", "turn_id": "playing", "tts_scrubbed": True},
        {"_type": "tts_delta", "turn_id": "playing", "delta": "Still talking."},
        {"_type": "turn_complete", "turn_id": "playing", "status": "completed"},
    ):
        await handle_event(event, **ctx, bot_id="helper-bot", user_id="caller")
    assert session.sent == ["Still talking."]
    other = voice_sessions.connect(asyncio.current_task())  # type: ignore[arg-type]
    mine = voice_sessions.connect(asyncio.current_task())  # type: ignore[arg-type]
    try:
        voice_sessions.admit(other, "helper-bot", "someone-else")
        await asyncio.sleep(0)
        assert ctx["current"]["synth"] is not None
        voice_sessions.admit(mine, "helper-bot", "caller")
        await wait_for_turn_end(ctx)

        async def closed() -> None:
            while not session.closed:
                await asyncio.sleep(0)

        await asyncio.wait_for(closed(), 2)
    finally:
        unsubscribe()
        voice_sessions.disconnect(other)
        voice_sessions.disconnect(mine)


@pytest.mark.asyncio
async def test_call_opening_while_a_reply_starts_drops_it(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    # TASK-3241 review: a call admitted while the turn's voice is still being
    # chosen must not let that turn publish and speak afterwards.
    from bawthub.voice_sessions import voice_sessions

    connection_id = voice_sessions.connect(asyncio.current_task())  # type: ignore[arg-type]
    real_reply_voice = vars(driver)["reply_voice"]

    async def admit_during_startup(template: Any, voice: str) -> Any:
        voice_sessions.admit(connection_id, "helper-bot", "caller")
        return await real_reply_voice(template, voice)

    monkeypatch.setattr(driver, "reply_voice", admit_during_startup)
    session = Session()
    ctx = context([session])
    try:
        for event in (
            {"_type": "turn_start", "turn_id": "racing", "tts_scrubbed": True},
            {"_type": "tts_delta", "turn_id": "racing", "delta": "Not now."},
            {"_type": "turn_complete", "turn_id": "racing", "status": "completed"},
        ):
            await handle_event(event, **ctx, bot_id="helper-bot", user_id="caller")
        assert ctx["current"]["synth"] is None
        assert session.sent == []
        assert not session.opened
        assert {"type": "turn_start", "turn_id": "racing"} not in messages(ctx)
    finally:
        voice_sessions.disconnect(connection_id)


def test_chat_turns_socket_is_served_by_the_route() -> None:
    # TASK-3241 review: a helper placed under the decorator took over this
    # endpoint once; the route must stay registered to the socket handler.
    endpoints = [
        getattr(route, "endpoint", None)
        for route in driver.router.routes
        if getattr(route, "path", None) == "/v1/tts/chat/turns"
    ]
    assert endpoints == [driver.tts_chat_turns_route]


@pytest.mark.asyncio
async def test_call_steer_hands_a_spoken_delivery_turn_to_the_call() -> None:
    # TASK-2997: a call utterance steered into a delivery turn chat voice was
    # speaking. The call speaks the rest, so chat voice stops at the steer
    # instead of saying the same reply a second time.
    from bawthub.tts.call_turns import mark_call_turn

    mark_call_turn("steered-call-msg")
    session = Session()
    ctx = context([session])
    for event in (
        {
            "_type": "turn_start",
            "turn_id": "relay",
            "tts_scrubbed": True,
            "trigger_message_id": "delivery-msg",
        },
        {"_type": "tts_delta", "turn_id": "relay", "delta": "Before the steer."},
        {
            "_type": "steer_lifecycle",
            "turn_id": "relay",
            "message_id": "steered-call-msg",
            "state": "started",
        },
        {"_type": "tts_delta", "turn_id": "relay", "delta": " The call says this."},
        {
            "_type": "turn_complete",
            "turn_id": "relay",
            "status": "completed",
            "tts_text": "Before the steer. The call says this.",
        },
    ):
        await handle_event(event, **ctx)
    assert session.sent == ["Before the steer."]
    await wait_for_turn_end(ctx)

    # A typed (non-call) steer leaves chat voice speaking the whole reply.
    typed = Session()
    ctx = context([typed])
    for event in (
        {
            "_type": "turn_start",
            "turn_id": "relay2",
            "tts_scrubbed": True,
            "trigger_message_id": "delivery-msg-2",
        },
        {"_type": "tts_delta", "turn_id": "relay2", "delta": "Before."},
        {
            "_type": "steer_lifecycle",
            "turn_id": "relay2",
            "message_id": "typed-msg",
            "state": "started",
        },
        {"_type": "tts_delta", "turn_id": "relay2", "delta": " After."},
        {"_type": "turn_complete", "turn_id": "relay2", "status": "completed"},
    ):
        await handle_event(event, **ctx)
    assert typed.sent == ["Before.", " After."]
    await wait_for_turn_end(ctx)


@pytest.mark.asyncio
async def test_missing_scrubbed_deltas_use_only_terminal_scrubbed_text() -> None:
    session = Session()
    ctx = context([session])
    await handle_event(
        {"_type": "turn_start", "turn_id": "fallback", "tts_scrubbed": True}, **ctx
    )
    await handle_event(
        {"_type": "text_delta", "turn_id": "fallback", "delta": "## **Hello**"}, **ctx
    )
    await handle_event(
        {
            "_type": "turn_complete",
            "turn_id": "fallback",
            "status": "completed",
            "tts_text": "Hello",
        },
        **ctx,
    )
    assert session.sent == ["Hello"]
    await wait_for_turn_end(ctx)


@pytest.mark.asyncio
async def test_missing_scrubbed_deltas_without_fallback_never_speak_raw() -> None:
    session = Session()
    ctx = context([session])
    await handle_event(
        {"_type": "turn_start", "turn_id": "missing", "tts_scrubbed": True}, **ctx
    )
    await handle_event(
        {"_type": "text_delta", "turn_id": "missing", "delta": "## **Hello**"}, **ctx
    )
    await handle_event(
        {"_type": "turn_complete", "turn_id": "missing", "status": "completed"}, **ctx
    )
    assert session.sent == []
    await wait_for_turn_end(ctx)


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "order",
    [
        [],
        [0],  # Only the final tail is lost.
        [0, 2],  # An interior block is lost.
        [2, 0, 1],  # A future block arrives before its prefix.
        [1, 2],  # The prefix is lost.
        [0, 1, 1, 2],  # A live duplicate is not spoken twice.
        [0, 1, 2],
    ],
)
async def test_terminal_text_recovers_only_missing_scrubbed_suffix(
    order: list[int],
) -> None:
    session = Session()
    ctx = context([session])
    blocks = ["Hello\n", "world.\n", "Again."]
    offsets = [0, len(blocks[0]), len("".join(blocks[:2]))]
    await handle_event(
        {"_type": "turn_start", "turn_id": "loss", "tts_scrubbed": True}, **ctx
    )
    for index in order:
        await handle_event(
            {
                "_type": "tts_delta",
                "turn_id": "loss",
                "delta": blocks[index],
                "tts_offset": offsets[index],
            },
            **ctx,
        )
    await handle_event(
        {
            "_type": "turn_complete",
            "turn_id": "loss",
            "status": "completed",
            "tts_text": "".join(blocks),
        },
        **ctx,
    )
    assert "".join(session.sent) == "".join(blocks)
    # Neither delayed deltas nor a duplicate terminal may append after EOS.
    for event in (
        {"_type": "tts_delta", "delta": blocks[-1], "tts_offset": offsets[-1]},
        {"_type": "turn_complete", "status": "completed", "tts_text": "".join(blocks)},
    ):
        await handle_event({**event, "turn_id": "loss"}, **ctx)
    assert "".join(session.sent) == "".join(blocks)
    await wait_for_turn_end(ctx)


@pytest.mark.asyncio
async def test_overlapping_scrubbed_deltas_use_character_offsets() -> None:
    session = Session()
    ctx = context([session])
    await handle_event(
        {"_type": "turn_start", "turn_id": "overlap", "tts_scrubbed": True}, **ctx
    )
    # Astral characters count as one Python character, not UTF-16 units.
    for offset, text in ((0, "Hi 😀\nwor"), (5, "world."), (0, "Hi 😀\n")):
        await handle_event(
            {
                "_type": "tts_delta",
                "turn_id": "overlap",
                "delta": text,
                "tts_offset": offset,
            },
            **ctx,
        )
    await handle_event(
        {
            "_type": "turn_complete",
            "turn_id": "overlap",
            "status": "completed",
            "tts_text": "Hi 😀\nworld.",
        },
        **ctx,
    )
    assert session.sent == ["Hi 😀\nwor", "ld."]
    await wait_for_turn_end(ctx)


@pytest.mark.asyncio
async def test_identical_blocks_at_distinct_offsets_are_both_spoken() -> None:
    session = Session()
    ctx = context([session])
    await handle_event(
        {"_type": "turn_start", "turn_id": "repeat", "tts_scrubbed": True}, **ctx
    )
    for offset in (0, 4):
        await handle_event(
            {
                "_type": "tts_delta",
                "turn_id": "repeat",
                "delta": "Yes\n",
                "tts_offset": offset,
            },
            **ctx,
        )
    await handle_event(
        {
            "_type": "turn_complete",
            "turn_id": "repeat",
            "status": "completed",
            "tts_text": "Yes\nYes\n",
        },
        **ctx,
    )
    assert session.sent == ["Yes\n", "Yes\n"]
    await wait_for_turn_end(ctx)


@pytest.mark.asyncio
@pytest.mark.parametrize("offset", [-1, True, "0"])
async def test_invalid_speech_offsets_leave_recovery_to_terminal(
    offset: object,
) -> None:
    session = Session()
    ctx = context([session])
    await handle_event(
        {"_type": "turn_start", "turn_id": "invalid", "tts_scrubbed": True}, **ctx
    )
    await handle_event(
        {
            "_type": "tts_delta",
            "turn_id": "invalid",
            "delta": "bad",
            "tts_offset": offset,
        },
        **ctx,
    )
    assert session.sent == []
    await handle_event(
        {
            "_type": "turn_complete",
            "turn_id": "invalid",
            "status": "completed",
            "tts_text": "Good.",
        },
        **ctx,
    )
    assert session.sent == ["Good."]
    await wait_for_turn_end(ctx)


@pytest.mark.asyncio
@pytest.mark.parametrize("terminal", ["Hello\ntail.", "Unrelated text."])
async def test_legacy_prefix_recovery_never_replays_mismatched_terminal(
    terminal: str,
) -> None:
    session = Session()
    ctx = context([session])
    await handle_event(
        {"_type": "turn_start", "turn_id": "legacy", "tts_scrubbed": True}, **ctx
    )
    await handle_event(
        {"_type": "tts_delta", "turn_id": "legacy", "delta": "Hello\n"}, **ctx
    )
    await handle_event(
        {
            "_type": "turn_complete",
            "turn_id": "legacy",
            "status": "completed",
            "tts_text": terminal,
        },
        **ctx,
    )
    assert session.sent == (
        ["Hello\n", "tail."] if terminal.startswith("Hello\n") else ["Hello\n"]
    )
    await wait_for_turn_end(ctx)


@pytest.mark.asyncio
@pytest.mark.parametrize("status", ["cancelled", "aborted"])
async def test_cancelled_speech_never_recovers_terminal_tail(status: str) -> None:
    session = Session()
    ctx = context([session])
    await handle_event(
        {"_type": "turn_start", "turn_id": "cancel", "tts_scrubbed": True}, **ctx
    )
    await handle_event(
        {
            "_type": "tts_delta",
            "turn_id": "cancel",
            "delta": "Hello\n",
            "tts_offset": 0,
        },
        **ctx,
    )
    await handle_event(
        {
            "_type": "turn_complete",
            "turn_id": "cancel",
            "status": status,
            "tts_text": "Hello\ntail.",
        },
        **ctx,
    )
    assert session.sent == ["Hello\n"]
    assert session.closed and ctx["current"]["synth"] is None
    # TASK-3788: the page hears that the turn ended; silence no longer implies it.
    assert messages(ctx)[-1] == {"type": "done", "turn_id": "cancel", "cancelled": True}


@pytest.mark.asyncio
async def test_inflight_delta_and_terminal_serialize_before_eos() -> None:
    class BlockedSession(Session):
        def __init__(self) -> None:
            super().__init__()
            self.entered = asyncio.Event()
            self.release = asyncio.Event()
            self.eos_count = 0

        async def send(self, text: str) -> None:
            self.entered.set()
            await self.release.wait()
            assert not self.eos.is_set(), "no text may be appended after EOS"
            await super().send(text)

        async def send_eos(self) -> None:
            self.eos_count += 1
            await super().send_eos()

    session = BlockedSession()
    ctx = context([session])
    await handle_event(
        {"_type": "turn_start", "turn_id": "race", "tts_scrubbed": True}, **ctx
    )
    delta = asyncio.create_task(
        handle_event(
            {
                "_type": "tts_delta",
                "turn_id": "race",
                "delta": "Hello\n",
                "tts_offset": 0,
            },
            **ctx,
        )
    )
    await asyncio.wait_for(session.entered.wait(), 2)
    terminal = {
        "_type": "turn_complete",
        "turn_id": "race",
        "status": "completed",
        "tts_text": "Hello\ntail.",
    }
    finish = asyncio.create_task(handle_event(terminal, **ctx))
    late = asyncio.create_task(
        handle_event(
            {
                "_type": "tts_delta",
                "turn_id": "race",
                "delta": "tail.",
                "tts_offset": 6,
            },
            **ctx,
        )
    )
    session.release.set()
    await asyncio.wait_for(asyncio.gather(delta, finish, late), 2)
    await handle_event(terminal, **ctx)
    assert session.sent == ["Hello\n", "tail."]
    assert session.eos_count == 1
    await wait_for_turn_end(ctx)


@pytest.mark.asyncio
async def test_barge_in_is_not_an_error() -> None:
    session = Session()
    ctx = context([session])
    await handle_event({"_type": "turn_start", "turn_id": "stop"}, **ctx)
    await handle_event(
        {"_type": "text_delta", "turn_id": "stop", "delta": "Hello."}, **ctx
    )
    await asyncio.sleep(0)
    await ctx["cancel_current"]()
    assert session.closed
    assert not any(m["type"] in ("error", "done") for m in messages(ctx))


@pytest.mark.asyncio
@pytest.mark.parametrize("ending", ["eof", "error"])
async def test_sse_exit_sends_fatal_frame_and_closes(
    monkeypatch: pytest.MonkeyPatch, ending: str
) -> None:
    from types import SimpleNamespace

    async def sse_loop(**_kwargs: object) -> None:
        if ending == "error":
            raise RuntimeError("upstream gone")

    async def select(_voice: str, strict: bool) -> tuple[object, str]:
        return object(), "v"

    async def hang() -> str:
        await asyncio.Event().wait()
        return ""

    monkeypatch.setattr(driver, "_sse_loop", sse_loop)
    monkeypatch.setattr(driver, "select_voice_template", select)
    monkeypatch.setattr(
        driver,
        "get_store",
        lambda: SimpleNamespace(get=lambda _c: SimpleNamespace(chat_output_gain=1.0)),
    )
    ws = AsyncMock()
    ws.query_params = {"bot_id": "b", "user_id": "u", "voice": "v"}
    ws.receive_text = hang
    await asyncio.wait_for(driver.tts_chat_turns_route(ws), 2)
    sent = [json.loads(c.args[0]) for c in ws.send_text.call_args_list]
    assert sent[-1]["fatal"] is True
    ws.close.assert_awaited()


@pytest.mark.asyncio
@pytest.mark.parametrize("scrubbed", [False, True])
async def test_opening_hold_keeps_a_one_word_start_with_what_follows(
    scrubbed: bool,
) -> None:
    # TASK-2949: "Right," alone was spoken, starved while the next delta was
    # pending, and the reply resumed after a click and a pause.
    kind = "tts_delta" if scrubbed else "text_delta"
    session = Session()
    ctx = context([session])
    await handle_event(
        {"_type": "turn_start", "turn_id": "t", "tts_scrubbed": scrubbed}, **ctx
    )
    await handle_event({"_type": kind, "turn_id": "t", "delta": "Right, "}, **ctx)
    assert session.sent == []
    rest = "that alert was the CI failure notifier posting."
    await handle_event({"_type": kind, "turn_id": "t", "delta": rest}, **ctx)
    assert session.sent == ["Right, " + rest]
    await handle_event({"_type": kind, "turn_id": "t", "delta": " More."}, **ctx)
    assert session.sent[-1] == " More."


@pytest.mark.asyncio
async def test_opening_hold_short_reply_is_spoken_at_turn_end() -> None:
    session = Session()
    ctx = context([session])
    await handle_event({"_type": "turn_start", "turn_id": "t"}, **ctx)
    await handle_event({"_type": "text_delta", "turn_id": "t", "delta": "Yes."}, **ctx)
    assert session.sent == []
    await handle_event(
        {"_type": "turn_complete", "turn_id": "t", "status": "ok"}, **ctx
    )
    assert session.sent == ["Yes."]
    await wait_for_turn_end(ctx)


class GatedSession(Session):
    """Keeps playing after EOS until the test releases it."""

    def __init__(self) -> None:
        super().__init__()
        self.release = asyncio.Event()
        self.finished = False

    async def stream(self) -> AsyncIterator[TTSAudioChunk]:
        await self.eos.wait()
        yield TTSAudioChunk(pcm=[0.1] * 4800, sample_rate=24000)
        await self.release.wait()
        self.finished = True


async def _speak_reply(ctx: Context, turn_id: str, ts: float | None = None) -> None:
    start: dict[str, Any] = {"_type": "turn_start", "turn_id": turn_id}
    if ts is not None:
        start["ts"] = ts
    await handle_event(start, **ctx)
    await handle_event(
        {"_type": "text_delta", "turn_id": turn_id, "delta": "Hi."}, **ctx
    )
    await handle_event(
        {"_type": "turn_complete", "turn_id": turn_id, "status": "ok"}, **ctx
    )


@pytest.mark.asyncio
async def test_bot_started_turn_waits_for_the_reply_being_spoken() -> None:
    first, second = GatedSession(), Session()
    ctx = context([first, second])
    await _speak_reply(ctx, "a")
    start_b = asyncio.create_task(
        handle_event(
            {
                "_type": "turn_start",
                "turn_id": "b",
                "author": {"entity_type": "bot", "entity_id": "dash"},
            },
            **ctx,
        )
    )
    await asyncio.sleep(0.05)
    assert not start_b.done()
    assert not first.closed
    first.release.set()
    await asyncio.wait_for(start_b, 2)
    assert first.finished
    assert ctx["current"]["synth"] is not None
    assert messages(ctx)[-1] == {"type": "turn_start", "turn_id": "b"}
    await ctx["cancel_current"]()


@pytest.mark.asyncio
async def test_user_message_still_interrupts_the_reply_being_spoken() -> None:
    first, second = GatedSession(), Session()
    ctx = context([first, second])
    await _speak_reply(ctx, "a")
    await asyncio.wait_for(
        handle_event(
            {
                "_type": "turn_start",
                "turn_id": "b",
                "author": {"entity_type": "user", "entity_id": "u1"},
            },
            **ctx,
        ),
        2,
    )
    assert first.closed and not first.finished
    await ctx["cancel_current"]()


@pytest.mark.asyncio
async def test_stop_ends_a_wait_for_the_reply_being_spoken() -> None:
    first, second = GatedSession(), Session()
    ctx = context([first, second])
    await _speak_reply(ctx, "a")
    start_b = asyncio.create_task(
        handle_event(
            {
                "_type": "turn_start",
                "turn_id": "b",
                "author": {"entity_type": "bot", "entity_id": "dash"},
            },
            **ctx,
        )
    )
    await asyncio.sleep(0.05)
    await ctx["cancel_current"]()  # the user's stop frame
    await asyncio.wait_for(start_b, 2)
    assert first.closed and not first.finished
    await ctx["cancel_current"]()


def _user_turn(turn_id: str, sent_at: float) -> dict[str, Any]:
    return {
        "_type": "turn_start",
        "turn_id": turn_id,
        "author": {"entity_type": "user", "entity_id": "u1"},
        "trigger_sent_at": sent_at,
    }


@pytest.mark.asyncio
async def test_user_message_sent_during_the_reply_interrupts_it() -> None:
    first, second = GatedSession(), Session()
    ctx = context([first, second])
    await _speak_reply(ctx, "a", ts=100.0)
    await asyncio.wait_for(handle_event(_user_turn("b", 105.0), **ctx), 2)
    assert first.closed and not first.finished
    await ctx["cancel_current"]()


@pytest.mark.asyncio
async def test_user_message_queued_before_the_reply_waits_for_it() -> None:
    first, second = GatedSession(), Session()
    ctx = context([first, second])
    await _speak_reply(ctx, "a", ts=100.0)
    start_b = asyncio.create_task(handle_event(_user_turn("b", 95.0), **ctx))
    await asyncio.sleep(0.05)
    assert not start_b.done()
    assert not first.closed
    first.release.set()
    await asyncio.wait_for(start_b, 2)
    assert first.finished
    assert messages(ctx)[-1] == {"type": "turn_start", "turn_id": "b"}
    await ctx["cancel_current"]()


def test_call_handoff_speaks_scrubbed_text_even_when_empty():
    """TASK-3700: a code-only reply hands the call nothing, never raw code."""
    from bawthub.tts.chat_tts_driver import call_handoff_text

    raw = "```bash\nls -la\n```"
    assert (
        call_handoff_text({"tts_scrubbed": True, "tts_text": "", "response_text": raw})
        == ""
    )
    assert call_handoff_text({"tts_text": "Run it.", "response_text": raw}) == "Run it."
    assert call_handoff_text({"tts_text": None, "response_text": "Plain."}) == "Plain."
