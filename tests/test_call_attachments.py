"""TASK-3867: the message box's attachments go with the caller's next words."""

import asyncio
import json
from typing import Any

import httpx
import pytest

import bawthub.handler as handler_mod
import bawthub.llm.llm_utils as llm_mod
import bawthub.openai_realtime_api_events as ora
from bawthub.call_attachments import CallAttachments, with_attachments
from bawthub.call_windows import CallWindows
from bawthub.carried_attachments import CarriedAttachments, Typed
from bawthub.handler import BawtHubHandler
from bawthub.llm import llm_utils
from bawthub.llm.llm_utils import USER_SILENCE_MARKER, StatelessLLMStream
from bawthub.llm_client import LLMEndpoint
from bawthub.reply import Reply
from tests.call_reply import start_reply

IMAGE = {"type": "image_url", "image_url": {"url": "data:image/png;base64,AA=="}}


def item(key: str, status: Any = "ready", **kw: Any) -> ora.BawtHubAttachment:
    if status == "ready" and "part" not in kw:
        kw.setdefault("attachment_id", f"asset-{key}")
    return ora.BawtHubAttachment(
        type="bawthub.attachment", key=key, status=status, **kw
    )


def told(handler: BawtHubHandler) -> bool:
    """Whether the page has been told to empty the box."""
    waiting = handler.output_queue._queue  # type: ignore[attr-defined]
    return any(isinstance(e, ora.BawtHubAttachmentsSent) for e in waiting)


def _refused(code: int) -> httpx.HTTPStatusError:
    request = httpx.Request("POST", "http://llm")
    return httpx.HTTPStatusError(
        "no", request=request, response=httpx.Response(code, request=request)
    )


@pytest.fixture
def call(monkeypatch: pytest.MonkeyPatch):
    """A handler whose LLM records what each message carried."""
    sent: list[list[str]] = []
    failures: list[BaseException] = []
    answer = asyncio.Event()
    answer.set()

    class FakeLLM:
        user_message_id = "u1"
        assistant_message_id = "a1"

        def __init__(self, **_: Any) -> None:
            self.attachments = None
            self.request_sent = False
            self.on_accepted = None
            self.on_sent: Any = None

        async def chat_completion(self, _messages: Any):
            sent.append(self.attachments.ids if self.attachments else [])
            if failures:
                failure = failures.pop()
                self.request_sent = not isinstance(
                    failure, (httpx.ConnectTimeout, httpx.ConnectError)
                )
                raise failure
            self.request_sent = True
            self.on_sent()
            await answer.wait()
            if self.on_accepted:
                self.on_accepted()
            yield "ok "

    handler = BawtHubHandler()
    handler.test_answer = answer  # type: ignore[attr-defined]
    monkeypatch.setattr(handler_mod, "StatelessLLMStream", FakeLLM)
    monkeypatch.setattr(llm_utils, "LLM_CONNECT_RETRY_DELAY_S", 0)

    async def start_up_tts(_reply: Reply):
        return None

    async def finalize(reply: Reply):
        reply.over = True

    asked: list[str] = []

    async def answer_spoken(*_a: Any, text: str, **_k: Any):
        asked.append(text)
        return None

    monkeypatch.setattr(handler, "start_up_tts", start_up_tts)
    monkeypatch.setattr(handler, "_end_turn", finalize)
    monkeypatch.setattr(handler_mod, "answer_spoken", answer_spoken)

    async def say(words: str, *typed: Typed) -> list[Any]:
        handler.chatbot.chat_history = [{"role": "user", "content": words}]
        reply = start_reply(handler)
        reply.typed = list(typed)
        await handler._generate_response_task(reply)  # pyright: ignore[reportPrivateUsage]
        events = []
        while not handler.output_queue.empty():
            events.append(handler.output_queue.get_nowait())
        return [e for e in events if isinstance(e, ora.BawtHubAttachmentsSent)]

    return handler, say, sent, failures, asked


@pytest.mark.asyncio
async def test_goes_once_with_the_next_words(call: Any):
    handler, say, sent, _, asked = call
    handler.attachments.update(item("a"))
    handler.attachments.update(item("b"))
    [event] = await say("what is this?")
    assert (event.keys, event.unsent) == (["a", "b"], [])
    assert (event.user_message_id, event.text) == ("u1", "what is this?")
    assert await say("and now?") == []
    assert sent == [["asset-a", "asset-b"], []]
    # Only the plain message may answer an open question form.
    assert asked == ["and now?"]


@pytest.mark.asyncio
async def test_waits_for_an_upload_that_finishes(call: Any):
    handler, say, sent, _, _ = call
    handler.attachments.update(item("a", "uploading"))
    turn = asyncio.create_task(say("look"))
    await asyncio.sleep(0.01)
    assert sent == []
    handler.attachments.update(item("a"))
    await turn
    assert sent == [["asset-a"]]


@pytest.mark.asyncio
async def test_slow_or_failed_uploads_stay_and_the_words_go(call: Any):
    handler, say, sent, _, _ = call
    handler.attachments = CallAttachments(wait_s=0.01)
    handler.attachments.update(item("slow", "uploading"))
    handler.attachments.update(item("bad", "failed"))
    handler.attachments.update(item("ok"))
    [event] = await say("look")
    assert (event.keys, event.unsent) == (["ok"], ["slow", "bad"])
    handler.attachments.update(item("slow"))
    await say("again")
    assert sent == [["asset-ok"], ["asset-slow"]]


@pytest.mark.asyncio
async def test_interrupted_while_waiting_takes_nothing(call: Any):
    handler, say, sent, _, _ = call
    handler.attachments.update(item("a", "uploading"))
    turn = asyncio.create_task(say("look"))
    await asyncio.sleep(0.01)
    turn.cancel()
    with pytest.raises(asyncio.CancelledError):
        await turn
    handler.attachments.update(item("a"))
    await say("look again")
    assert sent == [["asset-a"]]


async def _waiting_for_an_upload(handler: BawtHubHandler) -> list[Any]:
    """Words said with a photo still uploading; what the page has heard so far."""
    handler.attachments.update(item("a", "uploading"))
    await handler.add_chat_message_delta("What is this?", "user")
    assert await handler.generate_response()
    await asyncio.sleep(0.01)
    return _heard(handler)


def _heard(handler: BawtHubHandler) -> list[Any]:
    events = []
    while not handler.output_queue.empty():
        events.append(handler.output_queue.get_nowait())
    return [type(e) for e in events]


@pytest.mark.asyncio
async def test_the_page_keeps_the_words_until_they_go_out(call: Any):
    """TASK-4209: a drop during the upload wait used to lose them."""
    handler, _, sent, _, _ = call
    handler.page_id = "uploading-page"
    async with handler.quest_manager:
        assert ora.ResponseCreated not in await _waiting_for_an_upload(handler)
        # A page that dials again now is told that nothing went.
        assert not handler_mod.voice_sessions.sent_unseen("uploading-page", None)
        handler.attachments.update(item("a"))
        await asyncio.sleep(0.01)
        assert ora.ResponseCreated in _heard(handler)
        assert handler_mod.voice_sessions.sent_unseen("uploading-page", None)
        assert sent == [["asset-a"]]


@pytest.mark.asyncio
async def test_talking_on_during_the_wait_sends_all_of_it_once(call: Any):
    handler, _, sent, _, _ = call
    async with handler.quest_manager:
        await _waiting_for_an_upload(handler)
        await handler.interrupt_bot()
        assert ora.BawtHubUtteranceDiscarded not in _heard(handler)
        await handler.add_chat_message_delta("The red one.", "user")
        assert handler.chatbot.chat_history[-1] == {
            "role": "user",
            "content": "What is this? The red one.",
        }
        handler.attachments.update(item("a"))
        assert await handler.generate_response()
        await asyncio.sleep(0.01)
        assert sent == [["asset-a"]]
        # They are with the bot now, so a later interruption starts afresh.
        handler.reply.over = False
        await handler.interrupt_bot()
        assert handler.chatbot.conversation_state() == "waiting_for_user"


@pytest.mark.asyncio
async def test_the_page_hears_the_word_that_interrupts(call: Any):
    handler, *_ = call
    async with handler.quest_manager:
        await _waiting_for_an_upload(handler)
        await handler.output_queue.put(
            ora.ConversationItemInputAudioTranscriptionDelta(delta="The", start_time=0)
        )
        await handler.interrupt_bot()
        assert ora.ConversationItemInputAudioTranscriptionDelta in _heard(handler)


@pytest.mark.asyncio
async def test_words_that_may_have_answered_a_form_are_not_sent_again(
    call: Any, monkeypatch: pytest.MonkeyPatch
):
    handler, *_ = call
    handler.page_id = "form-page"

    async def in_flight(*, on_sent: Any, **_k: Any):
        on_sent()
        await asyncio.Event().wait()

    monkeypatch.setattr(handler_mod, "answer_spoken", in_flight)
    async with handler.quest_manager:
        await handler.add_chat_message_delta("Blue.", "user")
        assert await handler.generate_response()
        await asyncio.sleep(0.01)
        assert handler_mod.voice_sessions.sent_unseen("form-page", None)
        await handler.interrupt_bot()
        assert ora.ResponseCreated in _heard(handler)
        assert handler.chatbot.conversation_state() == "waiting_for_user"


@pytest.mark.asyncio
async def test_stop_during_the_wait_drops_the_words_here_and_on_the_page(call: Any):
    handler, _, sent, _, _ = call
    async with handler.quest_manager:
        await _waiting_for_an_upload(handler)
        await handler.stop_talking()
        assert ora.BawtHubUtteranceDiscarded in _heard(handler)
        assert handler.chatbot.conversation_state() == "waiting_for_user"
        assert sent == []


@pytest.mark.asyncio
@pytest.mark.parametrize("code,comes_back", [(503, True), (429, True), (500, False)])
async def test_only_a_definite_refusal_gives_them_back(
    call: Any, code: int, comes_back: bool
):
    handler, say, sent, failures, _ = call
    handler.attachments.update(item("a"))
    failures.append(_refused(code))
    events = await say("look")
    assert len(events) == (0 if comes_back else 1)  # the box keeps them
    await say("once more")
    assert sent[-1] == (["asset-a"] if comes_back else [])


@pytest.mark.asyncio
@pytest.mark.parametrize("code", [400, 404, 413, 422])
async def test_a_rejected_message_keeps_them_in_the_box_but_not_on_the_next(
    call: Any, code: int
):
    handler, say, sent, failures, _ = call
    handler.attachments.update(item("a"))
    failures.append(_refused(code))
    [event] = await say("look")
    assert (event.keys, event.rejected) == ([], ["a"])
    assert await say("and now?") == []
    assert sent == [["asset-a"], []]


@pytest.mark.asyncio
async def test_a_connect_timeout_gives_them_back(call: Any):
    handler, say, sent, failures, _ = call
    handler.attachments.update(item("a"))
    failures.append(httpx.ConnectTimeout("slow"))
    assert await say("look") == []
    await say("once more")
    assert sent[-1] == ["asset-a"]


@pytest.mark.asyncio
async def test_interrupted_before_the_retry_gives_them_back(
    call: Any, monkeypatch: pytest.MonkeyPatch
):
    handler, say, sent, failures, _ = call
    monkeypatch.setattr(llm_utils, "LLM_CONNECT_RETRY_DELAY_S", 60)
    handler.attachments.update(item("a"))
    failures.append(httpx.ConnectError("down"))
    turn = asyncio.create_task(say("look"))
    await asyncio.sleep(0.05)
    assert sent == [["asset-a"]]
    turn.cancel()
    with pytest.raises(asyncio.CancelledError):
        await turn
    # Nothing told the page to empty the box, so a hang-up here loses nothing.
    assert not told(handler)
    [event] = await say("once more")
    assert (event.keys, sent[-1]) == (["a"], ["asset-a"])


@pytest.mark.asyncio
async def test_the_box_empties_only_once_the_message_is_in(call: Any):
    handler, say, _, _, _ = call
    handler.test_answer.clear()
    handler.attachments.update(item("a"))
    turn = asyncio.create_task(say("look"))
    await asyncio.sleep(0.01)
    assert not told(handler)
    handler.test_answer.set()
    [event] = await turn
    assert event.keys == ["a"]


@pytest.mark.asyncio
async def test_a_typed_message_is_told_what_the_spoken_one_has(call: Any):
    handler, say, _, failures, _ = call

    def claims() -> list[list[str]]:
        waiting = list(handler.output_queue._queue)
        return [e.keys for e in waiting if isinstance(e, ora.BawtHubAttachmentsClaimed)]

    handler.test_answer.clear()
    handler.attachments.update(item("a"))
    turn = asyncio.create_task(say("look"))
    await asyncio.sleep(0.01)
    assert claims() == [["a"]]
    handler.test_answer.set()
    await turn

    # A message that never got in frees them again.
    handler.attachments.update(item("b"))
    failures.append(httpx.ConnectTimeout("slow"))
    seen: list[list[str]] = []
    put = handler.output_queue.put_nowait

    def record(event: Any) -> None:
        if isinstance(event, ora.BawtHubAttachmentsClaimed):
            seen.append(event.keys)
        put(event)

    handler.output_queue.put_nowait = record
    await say("again")
    assert seen == [["b"], []]


@pytest.mark.asyncio
async def test_interrupted_after_it_went_out_counts_as_sent(call: Any):
    handler, say, sent, _, _ = call
    handler.test_answer.clear()
    handler.attachments.update(item("a"))
    turn = asyncio.create_task(say("look"))
    await asyncio.sleep(0.01)
    turn.cancel()
    with pytest.raises(asyncio.CancelledError):
        await turn
    handler.test_answer.set()
    [event] = await say("next")
    assert (event.keys, sent) == (["a"], [["asset-a"], []])


@pytest.mark.asyncio
async def test_removed_from_the_box_while_going_out_stays_removed():
    held = CallAttachments()
    held.update(item("a"))
    held.update(item("b"))
    taken = await held.take()
    held.update(item("a", "removed"))
    held.give_back(taken)
    assert (await held.take()).ids == ["asset-b"]


@pytest.mark.asyncio
async def test_two_messages_out_at_once_keep_their_own():
    """TASK-4749: Narrator can hand over a second request before the first is in."""
    box = CallAttachments()
    told: list[Any] = []
    first, second = (
        CarriedAttachments(box, StatelessLLMStream(), words, told.append)
        for words in ("one", "two")
    )
    box.update(item("a"))
    await first.take()
    box.update(item("b"))
    await second.take()
    second.settle()
    # The page frees every claim when one message is in, so "a" is claimed anew.
    assert [e.keys for e in told] == [["a"], ["a", "b"], ["b"], ["a"]]
    first.settle(httpx.ConnectTimeout("slow"))
    assert told[-1].keys == []
    assert (await box.take()).ids == ["asset-a"]


@pytest.mark.asyncio
async def test_request_sent_only_once_a_real_connection_carries_it():
    import socket

    async def ask(port: int, words: str = "x") -> tuple[Any, asyncio.Task[None]]:
        llm = StatelessLLMStream(
            LLMEndpoint(f"http://127.0.0.1:{port}/v1"), bot="b", user_id="sam"
        )

        async def run() -> None:
            async for _ in llm.chat_completion([{"role": "user", "content": words}]):
                pass

        return llm, asyncio.create_task(run())

    with socket.socket() as free:
        free.bind(("127.0.0.1", 0))
        closed_port = free.getsockname()[1]
    llm, task = await ask(closed_port)
    with pytest.raises(httpx.ConnectError):
        await task
    assert not llm.request_sent

    # Interrupted while a big attachment is still going out: the other end has
    # only part of the request, so it can't have taken the message.
    async def never_reads(_r: asyncio.StreamReader, writer: asyncio.StreamWriter):
        connected.set()
        await release.wait()
        writer.close()

    connected, release = asyncio.Event(), asyncio.Event()
    stuck = await asyncio.start_server(never_reads, "127.0.0.1", 0, limit=1024)
    port = stuck.sockets[0].getsockname()[1]
    llm, task = await ask(port, "x" * 32_000_000)
    await asyncio.wait_for(connected.wait(), 5)
    await asyncio.sleep(0.2)
    assert not task.done()
    assert not llm.request_sent
    task.cancel()
    await asyncio.gather(task, return_exceptions=True)
    assert not llm.request_sent
    release.set()
    stuck.close()

    got = asyncio.Event()

    async def silent(reader: asyncio.StreamReader, writer: asyncio.StreamWriter):
        head = await reader.readuntil(b"\r\n\r\n")
        size = next(
            int(line.split(b":")[1])
            for line in head.lower().split(b"\r\n")
            if line.startswith(b"content-length")
        )
        await reader.readexactly(size)
        got.set()
        await reader.read()
        writer.close()

    server = await asyncio.start_server(silent, "127.0.0.1", 0)
    llm, task = await ask(server.sockets[0].getsockname()[1])
    told: list[bool] = []
    llm.on_sent = lambda: told.append(llm.request_sent)
    await asyncio.wait_for(got.wait(), 5)
    # Received but not answered yet: an interruption now counts as sent.
    assert llm.request_sent
    assert told == [True]
    task.cancel()
    await asyncio.gather(task, return_exceptions=True)
    server.close()


@pytest.mark.asyncio
async def test_silence_nudge_and_plain_typed_text_leave_the_box_alone(call: Any):
    handler, say, sent, _, _ = call
    handler.attachments.update(item("a"))
    await say(USER_SILENCE_MARKER)
    await say("typed", Typed("typed", False))
    await say("spoken")
    assert sent == [[], [], ["asset-a"]]


@pytest.mark.asyncio
async def test_interrupting_keeps_the_sent_event(call: Any):
    handler, _, _, _, _ = call
    handler.chatbot.chat_history = [{"role": "assistant", "content": "hello"}]
    event = ora.BawtHubAttachmentsSent(
        type="bawthub.attachments_sent",
        keys=["a"],
        unsent=[],
        user_message_id="u",
        text="t",
    )
    handler.output_queue.put_nowait(event)
    handler.output_queue.put_nowait(ora.ResponseAudioDone())
    await handler.interrupt_bot()
    left = []
    while not handler.output_queue.empty():
        left.append(handler.output_queue.get_nowait())
    assert event in left
    assert not any(isinstance(e, ora.ResponseAudioDone) for e in left)


@pytest.mark.asyncio
async def test_request_is_shaped_like_a_typed_send(monkeypatch: pytest.MonkeyPatch):
    bodies: list[dict[str, Any]] = []

    def answer(request: httpx.Request) -> httpx.Response:
        bodies.append(json.loads(request.content))
        return httpx.Response(200, text="data: [DONE]\n\n")

    real = httpx.AsyncClient
    monkeypatch.setattr(
        llm_mod.httpx,
        "AsyncClient",
        lambda **kw: real(transport=httpx.MockTransport(answer), **kw),
    )

    held = CallAttachments()
    held.update(item("a"))
    llm = StatelessLLMStream(bot="helper", user_id="sam")
    llm.attachments = await held.take()
    async for _ in llm.chat_completion([{"role": "user", "content": "look"}]):
        pass
    assert bodies[0]["messages"] == [
        {"role": "user", "content": "look", "attachment_ids": ["asset-a"]}
    ]


@pytest.mark.asyncio
async def test_private_parts_are_always_marked_not_stored():
    held = CallAttachments()
    held.update(item("a", part=IMAGE))
    message = with_attachments({"role": "user", "content": "look"}, await held.take())
    assert message == {
        "role": "user",
        "content": [{"type": "text", "text": "look"}, {**IMAGE, "no_store": True}],
    }


def test_other_windows_hear_what_was_sent():
    from types import SimpleNamespace

    windows = CallWindows()
    told: list[Any] = []
    windows._tell_others = lambda _call, frame: told.append(frame)  # type: ignore[method-assign]
    frame = {"type": "attachments", "event": {"keys": ["a"]}}
    windows._from_holder(SimpleNamespace(dialed=True), "attachments", frame)  # type: ignore[arg-type]
    assert told == [frame]


@pytest.mark.asyncio
async def test_a_stalled_upload_holds_up_only_one_message():
    held = CallAttachments(wait_s=0.01)
    held.update(item("a", "uploading"))
    assert (await held.take()).unsent == ["a"]
    held._wait_s = 60  # pyright: ignore[reportPrivateUsage]
    assert (await asyncio.wait_for(held.take(), 1)).unsent == ["a"]
    held.update(item("a"))
    assert (await held.take()).ids == ["asset-a"]


def test_removed_items_are_forgotten():
    held = CallAttachments()
    held.update(item("a"))
    held.update(item("a", "removed"))
    assert not held


@pytest.fixture
def settled(call: Any) -> list[tuple[str, str, str]]:
    """What the page heard of each text it typed."""
    heard: list[tuple[str, str, str]] = []
    put = call[0].output_queue.put_nowait

    def record(event: Any) -> None:
        if isinstance(event, ora.BawtHubPromptSettled):
            heard.append((event.prompt_id, event.outcome, event.text))
        put(event)

    call[0].output_queue.put_nowait = record
    return heard


@pytest.mark.asyncio
@pytest.mark.parametrize("own", [["asset-mine"], []])
async def test_a_typed_text_takes_its_own_attachments_and_leaves_the_box(
    call: Any, settled: Any, own: list[str]
):
    handler, say, sent, _, _ = call
    handler.attachments.update(item("draft"))
    handler.attachments.update(item("slow", "uploading"))
    await asyncio.wait_for(say("edited", Typed("edited", own, "p1")), 1)
    handler.attachments.update(item("slow", "removed"))
    await say("spoken")
    assert sent == [own, ["asset-draft"]]
    assert settled == [("p1", "admitted", "edited")]


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "failure", [httpx.ConnectTimeout("slow"), _refused(503), _refused(422)]
)
async def test_a_refused_typed_text_goes_back_and_nothing_takes_its_attachments(
    call: Any, settled: Any, failure: BaseException
):
    _, say, sent, failures, _ = call
    failures += [failure] * 3
    await say("edited", Typed("edited", ["asset-mine"], "p1"))
    failures.clear()
    await say("spoken")
    assert settled == [("p1", "refused", "edited")]
    assert sent[0] == ["asset-mine"]
    assert sent[-1] == []


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "failure",
    [
        _refused(500),
        _refused(502),
        httpx.RemoteProtocolError("cut"),
        httpx.ReadTimeout("slow"),
        ValueError("receipt"),
    ],
)
async def test_a_typed_text_that_may_have_got_in_is_unsure(
    call: Any, settled: Any, failure: BaseException
):
    _, say, sent, failures, _ = call
    failures.append(failure)
    await say("edited", Typed("edited", ["asset-mine"], "p1"))
    await say("spoken")
    assert settled == [("p1", "unsure", "edited")]
    assert sent == [["asset-mine"], []]


@pytest.mark.asyncio
async def test_a_refusal_gives_back_only_the_spoken_words(
    call: Any, monkeypatch: pytest.MonkeyPatch
):
    handler, say, _, failures, _ = call
    notices: list[Any] = []

    async def notice(_text: str, **kw: Any) -> None:
        notices.append((kw["refused"], kw["unsent_text"]))

    monkeypatch.setattr(handler, "_voice_notice", notice)
    failures += [_refused(503)]
    await say("wait buy milk please", Typed("buy milk", [], "p1"))
    assert notices == [(True, "wait please")]


@pytest.mark.asyncio
@pytest.mark.parametrize("sent_first", [False, True])
async def test_typed_text_cut_off_before_it_goes_out_joins_the_next_message(
    call: Any, sent_first: bool
):
    handler, _, _, _, _ = call
    handler.test_answer.clear()  # "two" stays on its way
    handler.chatbot.chat_history = [{"role": "user", "content": "one"}]
    reply = start_reply(handler)
    reply.typed = [Typed("one", ["asset-1"], "p1")]
    if sent_first:
        reply.unsent_words = ""
    handler.chatbot.chat_history.append({"role": "assistant", "content": ""})
    async with handler.quest_manager:
        await handler.interrupt_bot()
        await handler.receive_text_prompt("two", ["asset-2"], "p2")
        going = [t.prompt_id for t in handler.reply.typed]
        # An interruption replaces the queue, so read the one it left.
        settled = [
            (e.prompt_id, e.outcome)
            for e in handler.output_queue._queue
            if isinstance(e, ora.BawtHubPromptSettled)
        ]
    assert going == (["p2"] if sent_first else ["p1", "p2"])
    assert settled == ([("p1", "unsure")] if sent_first else [])


@pytest.mark.asyncio
async def test_typed_text_that_is_dropped_goes_back_to_the_page(call: Any):
    handler, _, _, _, _ = call
    handler._typed = [Typed("one", [], "p1")]  # pyright: ignore[reportPrivateUsage]
    await handler.discard_user_turn()
    [event] = [
        e
        for e in handler.output_queue._queue
        if isinstance(e, ora.BawtHubPromptSettled)
    ]
    assert (event.prompt_id, event.outcome) == ("p1", "refused")
