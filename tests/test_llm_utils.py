import asyncio
import gc
import json
from typing import Any

import httpx
import pytest
import pytest_asyncio
from openai import AsyncOpenAI

from bawthub.llm import llm_utils
from bawthub.llm.llm_utils import StatelessLLMStream, rechunk_to_words


class _OpenStream(httpx.AsyncByteStream):
    """SSE frames, then an open connection that never sends more."""

    def __init__(self, *frames: str):
        self.frames = frames

    async def __aiter__(self):
        for frame in self.frames:
            yield frame.encode()
        await asyncio.Event().wait()


def _sse(name: str, data: dict) -> str:
    return f"event: {name}\ndata: {json.dumps(data)}\n\n"


_RealAsyncClient = httpx.AsyncClient


def _same_transport(client: httpx.AsyncClient) -> httpx.AsyncClient:
    """A new client per AsyncClient() call (the question watch opens its own)
    over the test's mock transport."""
    return _RealAsyncClient(transport=vars(client)["_transport"])


def _with_events(respond: Any, events: Any = (), ws_calls: list | None = None) -> Any:
    """Serve llm-bawt's event stream (GET /v1/ws): hello, then ``events``."""

    def handler(request: httpx.Request) -> httpx.Response:
        if request.url.path == "/v1/ws":
            if ws_calls is not None:
                ws_calls.append(request)
            frames = [_sse("hello", {})] + [_sse("event", e) for e in events]
            return httpx.Response(200, stream=_OpenStream(*frames))
        return respond(request)

    return handler


@pytest.mark.asyncio
@pytest.mark.parametrize("session_id", [None, "fixture-chat-session"])
async def test_voice_request_forwards_only_explicit_session_binding(
    monkeypatch: pytest.MonkeyPatch, session_id: str | None
):
    requests = []

    def respond(request: httpx.Request) -> httpx.Response:
        requests.append(json.loads(request.content))
        return httpx.Response(200, text="data: [DONE]\n\n")

    client = httpx.AsyncClient(transport=httpx.MockTransport(_with_events(respond)))
    monkeypatch.setattr(
        llm_utils.httpx, "AsyncClient", lambda **kwargs: _same_transport(client)
    )
    llm = StatelessLLMStream(
        AsyncOpenAI(api_key="test", base_url="http://test/v1"),
        bot="fixture-bot",
        user_id="fixture-owner",
        session_id=session_id,
    )
    assert [
        text
        async for text in llm.chat_completion(
            [{"role": "user", "content": "Continue this chat."}]
        )
    ] == []
    assert len(requests) == 1
    assert requests[0]["bot_id"] == "fixture-bot"
    assert requests[0]["user"] == "fixture-owner"
    assert bool(requests[0]["user_message_id"])
    assert bool(requests[0]["assistant_message_id"])
    if session_id is None:
        assert "session_id" not in requests[0]
    else:
        assert requests[0]["session_id"] == session_id


@pytest.mark.asyncio
@pytest.mark.parametrize("prefix", ["data: ", llm_utils.EXTENSION_EVENT])
@pytest.mark.parametrize("feedback_fails", [False, True])
async def test_voice_feedback_reuses_request_ids_and_deduplicates_tool_starts(
    monkeypatch: pytest.MonkeyPatch,
    caplog: pytest.LogCaptureFixture,
    prefix: str,
    feedback_fails: bool,
) -> None:
    requests: list[dict[str, Any]] = []
    starts: list[str] = []

    async def tool_started(call_id: str) -> None:
        starts.append(call_id)
        if feedback_fails:
            raise RuntimeError("Private callback detail must not be logged")

    def respond(request: httpx.Request) -> httpx.Response:
        requests.append(json.loads(request.content))
        frames = [
            {"tool_calls": [{"id": "round-one", "function": {"name": "time"}}]},
            {"tool_calls": [{"id": "round-one", "function": {"arguments": "{}"}}]},
            {"tool_calls": [{"index": 0, "function": {"arguments": "continued"}}]},
            {"tool_calls": [{"id": "round-two", "function": {"name": "search"}}]},
            {"content": "The real answer."},
        ]
        return httpx.Response(
            200,
            text="".join(
                prefix + json.dumps({"choices": [{"delta": frame}]}) + "\n\n"
                for frame in frames
            )
            + "data: [DONE]\n\n",
        )

    client = httpx.AsyncClient(transport=httpx.MockTransport(_with_events(respond)))
    monkeypatch.setattr(
        llm_utils.httpx, "AsyncClient", lambda **kwargs: _same_transport(client)
    )
    llm = StatelessLLMStream(
        AsyncOpenAI(api_key="test", base_url="http://test/v1"),
        on_tool_start=tool_started,
    )
    ids = (llm.user_message_id, llm.assistant_message_id)
    assert all(ids)
    assert ids[0] != ids[1]
    assert [
        text
        async for text in llm.chat_completion([{"role": "user", "content": "Help."}])
    ] == ["The real answer."]
    assert starts == ["round-one", "round-two"]
    assert requests[0]["user_message_id"] == ids[0]
    assert requests[0]["assistant_message_id"] == ids[1]
    if feedback_fails:
        assert caplog.text.count("Voice tool feedback failed (RuntimeError)") == 2
        assert "Private callback detail" not in caplog.text


@pytest.mark.asyncio
async def test_call_speaks_a_question_form_once(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    # TASK-3251: on a call, the bot's AskUserQuestion form is read aloud.
    form = json.dumps(
        {"questions": [{"question": "Ship it?", "options": [{"label": "Yes"}]}]}
    )
    frames = [
        {"content": "One thing."},
        {
            "tool_calls": [
                {"id": "q1", "function": {"name": "AskUserQuestion", "arguments": form}}
            ]
        },
        {
            "tool_calls": [
                {"id": "q1", "function": {"name": "AskUserQuestion", "arguments": form}}
            ]
        },
        {"tool_calls": [{"id": "t1", "function": {"name": "time", "arguments": "{}"}}]},
    ]

    def respond(request: httpx.Request) -> httpx.Response:
        return httpx.Response(
            200,
            text="".join(
                "data: " + json.dumps({"choices": [{"delta": f}]}) + "\n\n"
                for f in frames
            )
            + "data: [DONE]\n\n",
        )

    client = httpx.AsyncClient(transport=httpx.MockTransport(_with_events(respond)))
    monkeypatch.setattr(
        llm_utils.httpx, "AsyncClient", lambda **kwargs: _same_transport(client)
    )
    llm = StatelessLLMStream(AsyncOpenAI(api_key="test", base_url="http://test/v1"))
    assert [
        t async for t in llm.chat_completion([{"role": "user", "content": "Go."}])
    ] == [
        "One thing.",
        " Question: Ship it? Options: one, Yes. ",
    ]


@pytest.mark.asyncio
async def test_voice_feedback_cancellation_still_stops_the_stream(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    async def tool_started(call_id: str) -> None:
        raise asyncio.CancelledError

    def respond(request: httpx.Request) -> httpx.Response:
        frame = {"choices": [{"delta": {"tool_calls": [{"id": "cancelled-call"}]}}]}
        return httpx.Response(
            200,
            text=llm_utils.EXTENSION_EVENT + json.dumps(frame) + "\n\n",
        )

    client = httpx.AsyncClient(transport=httpx.MockTransport(_with_events(respond)))
    monkeypatch.setattr(
        llm_utils.httpx, "AsyncClient", lambda **kwargs: _same_transport(client)
    )
    llm = StatelessLLMStream(
        AsyncOpenAI(api_key="test", base_url="http://test/v1"),
        on_tool_start=tool_started,
    )
    with pytest.raises(asyncio.CancelledError):
        _ = [
            text
            async for text in llm.chat_completion(
                [{"role": "user", "content": "Help."}]
            )
        ]


def test_local_voice_notice_defaults_to_service_and_can_correlate_feedback() -> None:
    from bawthub.openai_realtime_api_events import BawtHubVoiceNotice

    assert BawtHubVoiceNotice(text="Queued.").kind == "service"
    for kind in ("acknowledgement", "progress"):
        notice = BawtHubVoiceNotice(
            text="One moment.",
            kind=kind,
            user_message_id="user-turn",
            assistant_message_id="assistant-turn",
        )
        payload = notice.model_dump()
        assert payload["kind"] == kind
        assert payload["user_message_id"] == "user-turn"
        assert payload["assistant_message_id"] == "assistant-turn"
        assert "delta" not in payload


@pytest.mark.asyncio
async def test_rejected_session_is_not_retried_without_binding(
    monkeypatch: pytest.MonkeyPatch,
):
    requests = []

    def respond(request: httpx.Request) -> httpx.Response:
        requests.append(json.loads(request.content))
        return httpx.Response(404, json={"detail": "Session not found"})

    client = httpx.AsyncClient(transport=httpx.MockTransport(_with_events(respond)))
    monkeypatch.setattr(
        llm_utils.httpx, "AsyncClient", lambda **kwargs: _same_transport(client)
    )
    llm = StatelessLLMStream(
        AsyncOpenAI(api_key="test", base_url="http://test/v1"),
        bot="fixture-bot",
        user_id="fixture-owner",
        session_id="rejected-session",
    )
    with pytest.raises(httpx.HTTPStatusError):
        _ = [
            text
            async for text in llm.chat_completion(
                [{"role": "user", "content": "Continue."}]
            )
        ]
    assert len(requests) == 1
    assert requests[0]["session_id"] == "rejected-session"


async def make_iterator(s: str):
    parts = s.split("|")
    for part in parts:
        yield part


@pytest.mark.asyncio
async def test_rechunk_to_words():
    test_strings = [
        "hel|lo| |w|orld",
        "hello world",
        "hello \nworld",
        "hello| |world",
        "hello| |world|.",
        "h|e|l|l|o| |\tw|o|r|l|d|.",
        "h|e|l|l|o\n| |w|o|r|l|d|.",
    ]

    for s in test_strings:
        parts = [x async for x in rechunk_to_words(make_iterator(s))]
        assert parts[0] == "hello"
        assert parts[1] == " world" or parts[1] == " world."

    async def f(s: str):
        x = [x async for x in rechunk_to_words(make_iterator(s))]
        print(x)
        return x

    assert await f("i am ok") == ["i", " am", " ok"]
    assert await f(" i am ok") == [" i", " am", " ok"]
    assert await f(" they are ok") == [" they", " are", " ok"]
    assert await f("  foo bar") == [" foo", " bar"]
    assert await f(" \t foo  bar") == [" foo", " bar"]


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("stream", "expected"),
    [
        ("see https://example|.com/docs now", ["see", " now"]),
        ("see https://ex|ample.com/do|cs", ["see"]),
        ("see www.|example.com/x ok", ["see", " ok"]),
        (
            "read [the| docs](https://ex|ample.com/a) now",
            ["read", " the", " docs", " now"],
        ),
        ("read [the docs|](https://example.com|/a)", ["read", " the", " docs"]),
        ("a [b|] c", ["a", " [b]", " c"]),
        ("x[0] is| fine", ["x[0]", " is", " fine"]),
    ],
)
async def test_rechunk_strips_urls_split_across_deltas(
    stream: str, expected: list[str]
):
    """TASK-2265 — a URL split across deltas must be fully stripped."""
    assert [x async for x in rechunk_to_words(make_iterator(stream))] == expected


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("stream", "expected"),
    [
        # A fenced block is dropped whole, markers split across deltas.
        (
            "Run this:\n`|``bash\nls -la /tmp\n`|``\nThen check.",
            "Run this: Then check.",
        ),
        ("Run this:\n```|sh\necho hi\n```|\nDone.", "Run this: Done."),
        # An unclosed fence drops to the end.
        ("Here:\n```\nrm -rf |build", "Here:"),
        # Inline code is read as text, backticks stripped.
        (
            "Then run `pnpm install --fro|zen-lockfile` and wait.",
            "Then run pnpm install --frozen-lockfile and wait.",
        ),
        ("Open the `set|tings` page.", "Open the settings page."),
        ("Use `git status` now.", "Use git status now."),
        # An unclosed span is released at the end, without its backtick.
        ("a `b c", "a b c"),
    ],
)
async def test_rechunk_drops_code_from_speech(stream: str, expected: str):
    """TASK-3700 — code blocks are never read aloud; inline code is read as text."""
    words = [x async for x in rechunk_to_words(make_iterator(stream))]
    assert "".join(words).strip() == expected


@pytest.mark.asyncio
async def test_queued_voice_waits_for_exact_finished_reply(
    monkeypatch: pytest.MonkeyPatch,
):
    calls = []

    def respond(request: httpx.Request) -> httpx.Response:
        if request.url.path == "/v1/chat/pending-questions":
            return httpx.Response(200, json={"data": []})
        calls.append(request)
        if request.method == "POST":
            body = json.loads(request.content)
            return httpx.Response(
                200,
                text=(
                    "data: "
                    + json.dumps(
                        {
                            "object": "chat.completion.queued",
                            "delivery_id": "delivery-voice",
                            "user_message_id": body["user_message_id"],
                        }
                    )
                    + "\n\ndata: [DONE]\n\n"
                ),
            )
        assert request.url.path == "/v1/inter-bot-deliveries/delivery-voice/reply"
        assert request.url.params["bot_id"] == "nova"
        assert request.url.params["user_id"] == "operator"
        assert (
            request.url.params["user_message_id"]
            == json.loads(calls[0].content)["user_message_id"]
        )
        return httpx.Response(
            200,
            json={
                "delivery_id": "delivery-voice",
                "status": "DELIVERED",
                "response_text": "Here is the answer.",
            },
        )

    client = httpx.AsyncClient(transport=httpx.MockTransport(_with_events(respond)))
    monkeypatch.setattr(
        llm_utils.httpx, "AsyncClient", lambda **kwargs: _same_transport(client)
    )
    llm = StatelessLLMStream(
        AsyncOpenAI(api_key="test", base_url="http://test/v1"),
        bot="nova",
        user_id="operator",
    )
    assert [
        text async for text in llm.chat_completion([{"role": "user", "content": "Hi"}])
    ] == ["Here is the answer."]
    assert len(calls) == 2


@pytest.mark.asyncio
async def test_legacy_queued_voice_receipt_resolves_exact_delivery_scope(
    monkeypatch: pytest.MonkeyPatch,
):
    seen = []

    def respond(request: httpx.Request) -> httpx.Response:
        if request.url.path == "/v1/chat/pending-questions":
            return httpx.Response(200, json={"data": []})
        seen.append(request)
        if request.method == "POST":
            body = json.loads(request.content)
            return httpx.Response(
                200,
                text=(
                    "data: "
                    + json.dumps(
                        {
                            "object": "chat.completion.queued",
                            "delivery_id": "delivery-voice",
                            "user_message_id": body["user_message_id"],
                        }
                    )
                    + "\n\ndata: [DONE]\n\n"
                ),
            )
        if request.url.path.endswith("/reply"):
            assert request.url.params["bot_id"] == "backend-resolved-bot"
            assert request.url.params["user_id"] == "backend-resolved-user"
            return httpx.Response(
                200,
                json={
                    "delivery_id": "delivery-voice",
                    "status": "DELIVERED",
                    "response_text": "Here is the answer.",
                },
            )
        return httpx.Response(
            200,
            json={
                "delivery_id": "delivery-voice",
                "user_message_id": json.loads(seen[0].content)["user_message_id"],
                "target_bot_id": "backend-resolved-bot",
                "author": {"entity_type": "user", "entity_id": "backend-resolved-user"},
            },
        )

    client = httpx.AsyncClient(transport=httpx.MockTransport(_with_events(respond)))
    monkeypatch.setattr(
        llm_utils.httpx, "AsyncClient", lambda **kwargs: _same_transport(client)
    )
    llm = StatelessLLMStream(
        AsyncOpenAI(api_key="test", base_url="http://test/v1"), bot=None, user_id=None
    )
    assert [
        text async for text in llm.chat_completion([{"role": "user", "content": "Hi"}])
    ][-1] == "Here is the answer."
    assert len(seen) == 3
    # TASK-2265 — the detail and reply GETs carry the same auth as the POST.
    assert all(r.headers["Authorization"] == "Bearer test" for r in seen)


@pytest.mark.asyncio
async def test_accepted_voice_reply_lookup_failure_keeps_honest_pending_status(
    monkeypatch: pytest.MonkeyPatch,
):
    notices: list[str] = []

    async def notice(text: str) -> None:
        notices.append(text)

    def respond(request: httpx.Request) -> httpx.Response:
        if request.method == "POST":
            body = json.loads(request.content)
            return httpx.Response(
                200,
                text=(
                    "data: "
                    + json.dumps(
                        {
                            "object": "chat.completion.queued",
                            "delivery_id": "delivery-voice",
                            "user_message_id": body["user_message_id"],
                            "bot_id": "nova",
                            "user_id": "operator",
                        }
                    )
                    + "\n\ndata: [DONE]\n\n"
                ),
            )
        return httpx.Response(503, json={"error": "temporary lookup outage"})

    client = httpx.AsyncClient(transport=httpx.MockTransport(_with_events(respond)))
    monkeypatch.setattr(
        llm_utils.httpx, "AsyncClient", lambda **kwargs: _same_transport(client)
    )
    llm = StatelessLLMStream(
        AsyncOpenAI(api_key="test", base_url="http://test/v1"),
        bot=None,
        user_id=None,
        on_notice=notice,
    )
    output = [
        text async for text in llm.chat_completion([{"role": "user", "content": "Hi"}])
    ]
    assert output == [] and llm.settled
    assert notices == [
        "Your request was accepted, but I can't verify its reply yet. Check chat for the answer."
    ]


@pytest.mark.asyncio
async def test_queued_voice_rejects_mismatched_receipt(monkeypatch: pytest.MonkeyPatch):
    client = httpx.AsyncClient(
        transport=httpx.MockTransport(
            lambda request: httpx.Response(
                200,
                text='data: {"object":"chat.completion.queued","delivery_id":"delivery-voice",'
                '"user_message_id":"wrong"}\n\ndata: [DONE]\n\n',
            )
        )
    )
    monkeypatch.setattr(
        llm_utils.httpx, "AsyncClient", lambda **kwargs: _same_transport(client)
    )
    llm = StatelessLLMStream(
        AsyncOpenAI(api_key="test", base_url="http://test/v1"),
        bot="nova",
        user_id="operator",
    )
    with pytest.raises(ValueError, match="does not match"):
        _ = [
            text
            async for text in llm.chat_completion([{"role": "user", "content": "Hi"}])
        ]


@pytest.mark.asyncio
@pytest.mark.parametrize("wire_kind", ["comment", "legacy", "step_unavailable"])
@pytest.mark.parametrize("kind", ["turn_running", "system_hold"])
async def test_busy_voice_waits_for_reply_only_on_admission_wire(
    monkeypatch: pytest.MonkeyPatch, wire_kind: str, kind: str
):
    # TASK-3212: a busy (not steerable) or held bot is no reason to end the
    # call turn. The reply is spoken when it arrives; no busy notice.
    notices: list[str] = []
    calls: list[httpx.Request] = []

    def respond(request: httpx.Request) -> httpx.Response:
        if request.url.path == "/v1/chat/pending-questions":
            return httpx.Response(200, json={"data": []})
        calls.append(request)
        if request.method == "GET":
            pytest.fail("a busy voice call must never poll /reply")
            assert request.url.path == "/v1/inter-bot-deliveries/delivery-voice/reply"
            return httpx.Response(
                200,
                json={
                    "delivery_id": "delivery-voice",
                    "status": "DELIVERED",
                    "response_text": "The held reply.",
                },
            )
        assert request.method == "POST"
        assert request.headers["X-LLM-Bawt-Admission-Events"] == "comment"
        assert json.loads(request.content)["voice_input"] is True
        receipt = {
            "object": "chat.completion.queued",
            "delivery_id": "delivery-voice",
            "user_message_id": json.loads(request.content)["user_message_id"],
            "bot_id": "nova",
            "user_id": "operator",
            "busy": True,
            "steer_capable": False,
            "wait_reason": {"kind": kind},
        }
        if wire_kind == "legacy":
            text = "data: " + json.dumps(receipt) + "\n\ndata: [DONE]\n\n"
        elif wire_kind == "step_unavailable":
            # An older llm-bawt ends the admitted live step with this warning.
            warning = {
                "object": "service.warning",
                "warnings": ["voice_step_unavailable"],
            }
            text = (
                ": llm-bawt-admission " + json.dumps(receipt) + "\n\n"
                ": llm-bawt-event " + json.dumps(warning) + "\n\ndata: [DONE]\n\n"
            )
        else:
            # llm-bawt keeps the stream open and sends the exact reply.
            text = (
                ": llm-bawt-admission " + json.dumps(receipt) + "\n\n"
                ": waiting for admitted turn\n\n"
                + _chunk("The held reply.")
                + "data: [DONE]\n\n"
            )
        return httpx.Response(200, text=text)

    async def on_notice(text: str) -> None:
        notices.append(text)

    async def no_sleep(_seconds: float) -> None:
        return None

    client = httpx.AsyncClient(transport=httpx.MockTransport(_with_events(respond)))
    monkeypatch.setattr(
        llm_utils.httpx, "AsyncClient", lambda **kwargs: _same_transport(client)
    )
    monkeypatch.setattr(llm_utils.asyncio, "sleep", no_sleep)
    llm = StatelessLLMStream(
        AsyncOpenAI(api_key="test", base_url="http://test/v1"),
        bot="nova",
        user_id="operator",
        on_notice=on_notice,
    )
    output = [
        text async for text in llm.chat_completion([{"role": "user", "content": "Hi"}])
    ]
    if wire_kind == "comment":
        assert output == ["The held reply."]
        assert notices == []
    else:
        # No own-turn promise without the admission wire: never poll /reply,
        # whose answer may be a steered target's whole turn.
        assert output == [] and len(notices) == 1
        assert "reply will appear in chat" in notices[0] or "Check chat" in notices[0]
        assert all(r.method == "POST" for r in calls)
    # One submission; observation never cancels or resubmits the delivery.
    assert [r.method for r in calls].count("POST") == 1
    assert all(r.method in {"POST", "GET"} for r in calls)


@pytest.mark.asyncio
@pytest.mark.parametrize("busy,steer_capable", [(False, False), (True, True)])
async def test_idle_or_steerable_voice_observes_answer_not_busy_fallback(
    monkeypatch: pytest.MonkeyPatch, busy: bool, steer_capable: bool
):
    calls: list[httpx.Request] = []

    def respond(request: httpx.Request) -> httpx.Response:
        if request.url.path == "/v1/chat/pending-questions":
            return httpx.Response(200, json={"data": []})
        calls.append(request)
        receipt = {
            "object": "chat.completion.queued",
            "delivery_id": "delivery-voice",
            "user_message_id": json.loads(request.content)["user_message_id"],
            "busy": busy,
            "steer_capable": steer_capable,
            "wait_reason": {"kind": "turn_running"},
        }
        return httpx.Response(
            200,
            text=": llm-bawt-admission "
            + json.dumps(receipt)
            + "\n\n"
            + _chunk("An immediate answer.")
            + "data: [DONE]\n\n",
        )

    client = httpx.AsyncClient(transport=httpx.MockTransport(_with_events(respond)))
    monkeypatch.setattr(
        llm_utils.httpx, "AsyncClient", lambda **kwargs: _same_transport(client)
    )
    llm = StatelessLLMStream(
        AsyncOpenAI(api_key="test", base_url="http://test/v1"),
        bot="nova",
        user_id="operator",
    )
    assert [
        text async for text in llm.chat_completion([{"role": "user", "content": "Hi"}])
    ] == ["An immediate answer."]
    assert len(calls) == 1


@pytest.mark.asyncio
@pytest.mark.parametrize("prefix", ["data: ", ": llm-bawt-event "])
async def test_next_step_unavailable_is_on_screen_only_spoken_notice_without_repoll(
    monkeypatch: pytest.MonkeyPatch, prefix: str
):
    calls: list = []
    notices: list[str] = []

    async def notice(text: str) -> None:
        notices.append(text)

    wire = (
        prefix
        + json.dumps(
            {"object": "service.warning", "warnings": ["voice_step_unavailable"]}
        )
        + "\n\n"
        + _chunk("Must never be read")
    )
    llm = _stream_llm(monkeypatch, wire, calls, on_notice=notice)
    output = [
        text async for text in llm.chat_completion([{"role": "user", "content": "Hi"}])
    ]
    assert output == [] and llm.settled
    assert len(notices) == len(calls) == 1
    assert "next step" in notices[0] and "Check chat" in notices[0]


@pytest.mark.asyncio
async def test_cancelled_or_merged_message_ends_with_no_words_and_no_notice(
    monkeypatch: pytest.MonkeyPatch,
):
    notices: list[str] = []

    async def notice(text: str) -> None:
        notices.append(text)

    warning = {"object": "service.warning", "warnings": ["voice_step_steered"]}
    wire = ": llm-bawt-event " + json.dumps(warning) + "\n\ndata: [DONE]\n\n"
    llm = _stream_llm(monkeypatch, wire, [], on_notice=notice)
    output = [
        text async for text in llm.chat_completion([{"role": "user", "content": "Hi"}])
    ]
    assert output == notices == []
    assert llm.settled


def _stream_llm(
    monkeypatch: pytest.MonkeyPatch, wire: str, seen: list, **kwargs: Any
) -> StatelessLLMStream:
    def respond(request: httpx.Request) -> httpx.Response:
        if request.url.path == "/v1/chat/pending-questions":
            return httpx.Response(200, json={"data": []})
        seen.append(request)
        return httpx.Response(200, text=wire)

    client = httpx.AsyncClient(transport=httpx.MockTransport(_with_events(respond)))
    monkeypatch.setattr(llm_utils.httpx, "AsyncClient", lambda **_kwargs: client)
    return StatelessLLMStream(
        AsyncOpenAI(api_key="test", base_url="http://test/v1"),
        bot="nova",
        user_id="operator",
        **kwargs,
    )


def _chunk(content: str) -> str:
    return (
        "data: "
        + json.dumps(
            {
                "object": "chat.completion.chunk",
                "choices": [{"index": 0, "delta": {"content": content}}],
            }
        )
        + "\n\n"
    )


@pytest.mark.asyncio
async def test_voice_reads_animation_from_negotiated_extension_comment(
    monkeypatch: pytest.MonkeyPatch,
):
    """TASK-1144: a plain OpenAI stream drops the animation sidecar, so voice
    negotiates it as a ': llm-bawt-event ' comment and still captures it."""
    seen: list = []
    holder: list = [None]
    wire = (
        ": connected\n\n"
        + _chunk("Hello")
        + ": llm-bawt-event "
        + json.dumps({"object": "service.animation", "animation": "wave"})
        + "\n\n"
        + _chunk(" there.")
        + "data: [DONE]\n\n"
    )
    llm = _stream_llm(monkeypatch, wire, seen, animation_holder=holder)
    result = [
        text async for text in llm.chat_completion([{"role": "user", "content": "Hi"}])
    ]
    assert "".join(result) == "Hello there."
    assert holder[0] == "wave"
    assert seen[0].headers["X-LLM-Bawt-Extension-Events"] == "comment"


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "code,shown",
    [
        (
            504,
            "Your request is still being processed. Its reply will appear in chat when ready.",
        ),
        (502, "I couldn't get a reply to that request."),
    ],
)
async def test_voice_shows_an_honest_status_for_a_stream_error(
    monkeypatch: pytest.MonkeyPatch,
    code: int,
    shown: str,
):
    notices: list[str] = []

    async def notice(text: str) -> None:
        notices.append(text)

    wire = (
        "data: "
        + json.dumps({"error": {"message": "x", "type": "server_error", "code": code}})
        + "\n\n"
    )
    llm = _stream_llm(monkeypatch, wire, [], on_notice=notice)
    result = [
        text async for text in llm.chat_completion([{"role": "user", "content": "Hi"}])
    ]
    assert result == [] and notices == [shown]


@pytest.mark.asyncio
async def test_steered_voice_step_unavailable_never_speaks_reply_fallback(
    monkeypatch: pytest.MonkeyPatch,
):
    # TASK-3212: a steered delivery's /reply may be the target turn's whole
    # answer, so an unavailable step keeps the notice and never polls it.
    calls: list[httpx.Request] = []
    notices: list[str] = []

    async def notice(text: str) -> None:
        notices.append(text)

    def respond(request: httpx.Request) -> httpx.Response:
        if request.url.path == "/v1/chat/pending-questions":
            return httpx.Response(200, json={"data": []})
        calls.append(request)
        assert request.method == "POST"
        receipt = {
            "object": "chat.completion.queued",
            "delivery_id": "delivery-voice",
            "user_message_id": json.loads(request.content)["user_message_id"],
            "bot_id": "nova",
            "user_id": "operator",
            "busy": True,
            "steer_capable": True,
            "wait_reason": {"kind": "turn_running"},
        }
        warning = {"object": "service.warning", "warnings": ["voice_step_unavailable"]}
        return httpx.Response(
            200,
            text=": llm-bawt-admission " + json.dumps(receipt) + "\n\n"
            ": llm-bawt-event " + json.dumps(warning) + "\n\ndata: [DONE]\n\n",
        )

    client = httpx.AsyncClient(transport=httpx.MockTransport(_with_events(respond)))
    monkeypatch.setattr(
        llm_utils.httpx, "AsyncClient", lambda **kwargs: _same_transport(client)
    )
    llm = StatelessLLMStream(
        AsyncOpenAI(api_key="test", base_url="http://test/v1"),
        bot="nova",
        user_id="operator",
        on_notice=notice,
    )
    output = [
        text async for text in llm.chat_completion([{"role": "user", "content": "Hi"}])
    ]
    assert len(calls) == 1
    assert output == []
    assert len(notices) == 1 and "couldn't get a spoken reply" in notices[0]


@pytest.mark.asyncio
async def test_queued_agent_turn_speaks_its_new_question(
    monkeypatch: pytest.MonkeyPatch,
):
    """TASK-3268: an agent turn blocked on a question form never delivers a
    reply; the call reads the form it opened aloud and binds it."""
    polls = {"questions": 0}
    earlier = {
        "tool_use_id": "old",
        "tool_name": "AskUserQuestion",
        "arguments": {
            "questions": [
                {"question": "Old?", "options": [{"label": "A"}, {"label": "B"}]}
            ]
        },
    }
    new = {
        "tool_use_id": "toolu_new",
        "tool_name": "AskUserQuestion",
        "arguments": {
            "questions": [
                {
                    "question": "Tea or coffee?",
                    "options": [{"label": "Tea"}, {"label": "Coffee"}],
                }
            ]
        },
    }

    def respond(request: httpx.Request) -> httpx.Response:
        if request.method == "POST":
            body = json.loads(request.content)
            return httpx.Response(
                200,
                text="data: "
                + json.dumps(
                    {
                        "object": "chat.completion.queued",
                        "delivery_id": "d1",
                        "user_message_id": body["user_message_id"],
                        "bot_id": "nova",
                        "user_id": "operator",
                    }
                )
                + "\n\ndata: [DONE]\n\n",
            )
        if request.url.path == "/v1/chat/pending-questions":
            polls["questions"] += 1
            rows = [earlier] if polls["questions"] == 1 else [earlier, new]
            return httpx.Response(200, json={"data": rows})
        return httpx.Response(200, json={"delivery_id": "d1", "status": "DISPATCHING"})

    client = httpx.AsyncClient(transport=httpx.MockTransport(_with_events(respond)))
    monkeypatch.setattr(
        llm_utils.httpx, "AsyncClient", lambda **kwargs: _same_transport(client)
    )
    monkeypatch.setattr(llm_utils.asyncio, "sleep", _no_sleep)
    llm = StatelessLLMStream(
        AsyncOpenAI(api_key="test", base_url="http://test/v1"),
        bot="nova",
        user_id="operator",
    )
    out = [
        t async for t in llm.chat_completion([{"role": "user", "content": "Ask me"}])
    ]
    assert len(out) == 1 and "Tea or coffee?" in out[0] and "Old?" not in out[0]
    assert llm.spoken_question_id == "toolu_new"
    # TASK-3498: one read before the wait and one once the event stream is
    # attached (it catches this form); no per-second polling.
    assert polls["questions"] == 2


async def _no_sleep(_seconds: float) -> None:
    return None


@pytest.mark.asyncio
async def test_admitted_agent_turn_speaks_question_while_stream_waits(
    monkeypatch: pytest.MonkeyPatch,
):
    """TASK-3268: on the admission wire the reply stream stays open while the
    agent blocks on its form; the call reads the new form aloud anyway.
    TASK-3498: the form arrives as llm-bawt's live event, not by polling."""
    polls = {"questions": 0}
    ws_calls: list = []
    new = {
        "tool_use_id": "toolu_new",
        "tool_name": "AskUserQuestion",
        "arguments": {
            "questions": [
                {
                    "question": "Tea or coffee?",
                    "options": [{"label": "Tea"}, {"label": "Coffee"}],
                }
            ]
        },
    }

    def respond(request: httpx.Request) -> httpx.Response:
        if request.method == "POST":
            body = json.loads(request.content)
            frame = (
                llm_utils.ADMISSION_EVENT
                + json.dumps(
                    {
                        "object": "chat.completion.queued",
                        "delivery_id": "d1",
                        "user_message_id": body["user_message_id"],
                        "bot_id": "nova",
                        "user_id": "operator",
                    }
                )
                + "\n\n"
            )
            return httpx.Response(200, stream=_OpenStream(frame))
        assert request.url.path == "/v1/chat/pending-questions"
        polls["questions"] += 1
        return httpx.Response(200, json={"data": []})

    events = [
        # Replayed, foreign-tool and plain events are not this turn's form.
        {"_type": "tool_await_result", "replayed": True, **new, "tool_use_id": "stale"},
        {"_type": "tool_await_result", **new, "tool_name": "Bash", "tool_use_id": "b"},
        {"_type": "text_delta", "text": "hm"},
        {"_type": "tool_await_result", "bot_id": "nova", "user_id": "operator", **new},
    ]
    client = httpx.AsyncClient(
        transport=httpx.MockTransport(_with_events(respond, events, ws_calls))
    )
    monkeypatch.setattr(
        llm_utils.httpx, "AsyncClient", lambda **kwargs: _same_transport(client)
    )
    llm = StatelessLLMStream(
        AsyncOpenAI(api_key="test", base_url="http://test/v1"),
        bot="nova",
        user_id="operator",
    )
    out = await asyncio.wait_for(_collect(llm), timeout=5)
    assert len(out) == 1 and "Tea or coffee?" in out[0]
    assert llm.spoken_question_id == "toolu_new"
    assert polls["questions"] == 2
    assert len(ws_calls) == 1
    params = ws_calls[0].url.params
    assert (params["bot_id"], params["user_id"]) == ("nova", "operator")
    assert params["consumer_id"].startswith("call-question-")


async def _collect(llm: StatelessLLMStream) -> list[str]:
    return [
        t async for t in llm.chat_completion([{"role": "user", "content": "Ask me"}])
    ]


class _FailsWhenClosed(httpx.AsyncByteStream):
    """One line, then a quiet connection whose open read fails on close."""

    def __init__(self):
        self.reading = asyncio.Event()
        self.closed = asyncio.Event()

    async def __aiter__(self):
        yield b"first\n"
        self.reading.set()
        await self.closed.wait()
        raise httpx.ReadError("")

    async def aclose(self):
        self.closed.set()


@pytest_asyncio.fixture
async def loop_errors():
    """What asyncio would log, such as "Task exception was never retrieved"."""
    errors: list[dict] = []
    loop = asyncio.get_running_loop()
    loop.set_exception_handler(lambda _loop, context: errors.append(context))
    yield errors
    loop.set_exception_handler(None)


async def _settle() -> None:
    for _ in range(5):
        await asyncio.sleep(0)
    gc.collect()
    await asyncio.sleep(0)


@pytest.mark.asyncio
async def test_interrupting_a_queued_reply_collects_its_open_read(
    loop_errors: list[dict],
):
    """TASK-3822: the caller talks over a queued turn while its stream is quiet."""
    stream = _FailsWhenClosed()
    llm = StatelessLLMStream(AsyncOpenAI(api_key="test", base_url="http://test/v1"))
    asker = asyncio.create_task(asyncio.Event().wait())
    lines: list = []

    async def consume():
        async with httpx.AsyncClient(
            transport=httpx.MockTransport(lambda _: httpx.Response(200, stream=stream))
        ) as http:
            async with http.stream("GET", "http://test/") as resp:
                watched = llm._watched_lines(  # pyright: ignore[reportPrivateUsage]
                    resp, {"task": asker}
                )
                async for line in watched:
                    lines.append(line)

    task = asyncio.create_task(consume())
    await stream.reading.wait()
    await asyncio.sleep(0)
    task.cancel()
    with pytest.raises(asyncio.CancelledError):
        await task
    asker.cancel()
    del task
    await _settle()
    assert lines == ["first"]
    assert loop_errors == []


@pytest.mark.asyncio
async def test_rechunk_collects_a_read_that_failed_as_it_was_stopped(
    loop_errors: list[dict],
):
    async def stream():
        yield "Done. "
        raise httpx.ReadError("")

    marked = llm_utils._idle_marked(  # pyright: ignore[reportPrivateUsage]
        stream(), 0.05
    )
    assert await anext(marked) == "Done. "
    waiting = asyncio.ensure_future(anext(marked))
    await asyncio.sleep(0)
    await asyncio.sleep(0)  # the read has failed; the reader hasn't seen it yet
    waiting.cancel()
    with pytest.raises((asyncio.CancelledError, httpx.ReadError)):
        await waiting
    del waiting
    await _settle()
    assert loop_errors == []


@pytest.mark.asyncio
async def test_rechunk_releases_finished_sentence_when_stream_stalls():
    """TASK-3528: a tool-call pause must not strand the sentence's last word."""
    release = asyncio.Event()

    async def stream():
        yield "your last couple of messages."
        await release.wait()
        yield " Next part"

    out: list[str] = []

    async def consume():
        async for word in rechunk_to_words(stream(), idle_flush_s=0.05):
            out.append(word)

    task = asyncio.create_task(consume())
    await asyncio.sleep(0.2)
    assert out[-1] == " messages."
    release.set()
    await task
    assert "".join(out) == "your last couple of messages. Next part"


@pytest.mark.asyncio
async def test_rechunk_holds_unfinished_word_when_stream_stalls():
    release = asyncio.Event()

    async def stream():
        yield "half a wo"
        await release.wait()
        yield "rd done"

    out: list[str] = []

    async def consume():
        async for word in rechunk_to_words(stream(), idle_flush_s=0.05):
            out.append(word)

    task = asyncio.create_task(consume())
    await asyncio.sleep(0.2)
    assert out == ["half", " a"]
    release.set()
    await task
    assert out == ["half", " a", " word", " done"]


@pytest.mark.asyncio
@pytest.mark.parametrize("size", [1, 3, 1000])
async def test_list_items_are_spoken_as_separate_sentences(size: int):
    """TASK-3833: no bullet is read out, and each item ends with a pause."""
    text = (
        "Voices:\n\n- Al\n- Is it Vex?\n  * Nova  \n1. first\n2) second\n\n"
        "10 people - not a list\nend\n- last one"
    )

    async def deltas():
        for i in range(0, len(text), size):
            yield text[i : i + size]

    spoken = "".join([w async for w in rechunk_to_words(deltas())])
    assert spoken == (
        "Voices: Al. Is it Vex? Nova. first. second. "
        "10 people - not a list end last one"
    )
