# pyright: reportPrivateUsage=false
"""TASK-4094 — a call that sends only when the caller says a phrase."""

import asyncio

import pytest

import bawthub.openai_realtime_api_events as ora
from bawthub.handler import BawtHubHandler
from bawthub.llm.llm_utils import USER_SILENCE_MARKER
from bawthub.send_keyword import take_send_keyword, usable
from bawthub.transcript_cleanup import Cleanup


@pytest.mark.parametrize(
    ("heard", "left"),
    [
        ("Buy milk. Send it.", "Buy milk."),
        ("Buy milk, send it", "Buy milk"),
        ("buy milk send it", "buy milk"),  # an engine without punctuation
        ("buy milk sendit", "buy milk"),
        ("Buy milk. Sent it.", "Buy milk."),  # one wrong letter
        ("SEND, it!", ""),
        ("Tell her and wait. And. Send it", "Tell her and wait. And."),
    ],
)
def test_keyword_at_the_end_is_taken_off(heard: str, left: str) -> None:
    assert take_send_keyword(heard, "send it") == left


@pytest.mark.parametrize(
    "heard",
    [
        "send it to John",
        "Draft the email and send it",
        "I'll send it.",
        "Did you send? It broke",
        "Did you send? It",
        "resend it",
        "how should we spend it",
        "it",
        "",
    ],
)
def test_keyword_elsewhere_stays_in_the_message(heard: str) -> None:
    assert take_send_keyword(heard, "send it") is None


def test_any_phrase_works_and_an_empty_one_never_matches() -> None:
    assert take_send_keyword("Call the shop. Over and out.", "Over & out") is None
    assert take_send_keyword("Call the shop over an out", "over and out") is None
    assert take_send_keyword("Call the shop, over ant out", "Over and out") == (
        "Call the shop"
    )
    assert take_send_keyword("Appelle Léa, terminé", "termine") == "Appelle Léa"
    assert take_send_keyword("hello", " ") is None
    # Too short to forgive a wrong letter.
    assert take_send_keyword("buy milk dune", "done") is None
    assert not usable("?!")


def _handler(text: str, keyword: str = "send it") -> tuple[BawtHubHandler, list[str]]:
    handler = BawtHubHandler()
    handler.chatbot.chat_history = [
        {"role": "assistant", "content": "Hello."},
        {"role": "user", "content": text},
    ]
    handler.phase = "captured"
    handler.review.keyword = keyword
    handler.review.seconds = 0.02
    sent: list[str] = []

    async def generate() -> None:
        sent.append(handler.chatbot.chat_history[-1]["content"])
        handler.force_response_pending = False
        await handler.set_phase("waiting_llm")

    handler.generate_response = generate  # type: ignore[method-assign]
    return handler, sent


def _pending(handler: BawtHubHandler) -> list[ora.BawtHubPendingSubmit]:
    out = []
    while not handler.output_queue.empty():
        event = handler.output_queue.get_nowait()
        if isinstance(event, ora.BawtHubPendingSubmit):
            out.append(event)
    return out


@pytest.mark.asyncio
async def test_a_pause_without_the_keyword_never_sends() -> None:
    handler, sent = _handler("Buy milk.")
    await handler.review.submit_or_review()
    await asyncio.sleep(0.06)  # past the countdown it would have had

    assert sent == []
    assert handler.phase == "review"
    assert [(p.text, p.keyword) for p in _pending(handler)] == [
        ("Buy milk.", "send it")
    ]

    # More speech joins it, and the keyword sends the whole thing.
    await handler.set_phase("listening")
    await handler.add_chat_message_delta("And eggs. Send it.", "user")
    await handler.set_phase("captured")
    await handler.review.submit_or_review()
    assert sent == ["Buy milk. And eggs."]
    assert _pending(handler) == []


@pytest.mark.asyncio
async def test_keyword_mid_sentence_keeps_waiting() -> None:
    handler, sent = _handler("Send it to John tomorrow.")
    await handler.review.submit_or_review()
    assert (sent, handler.phase) == ([], "review")


@pytest.mark.asyncio
async def test_a_changed_keyword_replaces_the_old_one() -> None:
    handler, sent = _handler("Buy milk. Send it.")
    await handler.update_session(
        ora.SessionConfig(allow_recording=False, send_keyword="over and out")
    )
    await handler.review.submit_or_review()
    assert (sent, handler.phase) == ([], "review")

    handler, sent = _handler("Buy milk. Over and out.", "over and out")
    await handler.review.submit_or_review()
    assert sent == ["Buy milk."]


@pytest.mark.asyncio
async def test_off_sends_after_a_pause_with_the_words_untouched() -> None:
    handler, sent = _handler("Buy milk. Send it.", keyword="")
    await handler.review.submit_or_review()
    assert [(p.text, p.keyword) for p in _pending(handler)] == [
        ("Buy milk. Send it.", None)
    ]
    await asyncio.sleep(0.06)
    assert sent == ["Buy milk. Send it."]


@pytest.mark.asyncio
async def test_send_now_sends_what_is_held() -> None:
    handler, sent = _handler("Buy milk.")
    await handler.review.submit_or_review()
    await handler.force_response()
    assert handler.review.submit_task is not None
    await handler.review.submit_task
    assert sent == ["Buy milk."]


@pytest.mark.asyncio
async def test_turning_it_off_sends_held_words_the_usual_way() -> None:
    handler, sent = _handler("Buy milk.")
    await handler.review.submit_or_review()
    await handler.update_session(
        ora.SessionConfig(allow_recording=False, send_keyword="")
    )
    assert handler.review.submit_task is not None
    await handler.review.submit_task
    assert (sent, handler.phase) == ([], "review")
    await asyncio.sleep(0.06)
    assert sent == ["Buy milk."]


@pytest.mark.asyncio
async def test_keyword_alone_sends_nothing() -> None:
    handler, sent = _handler("Send it.")
    await handler.review.submit_or_review()
    assert (sent, handler.phase) == ([], "listening")
    assert handler.chatbot.chat_history[-1]["content"] == ""


@pytest.mark.asyncio
async def test_cancel_discards_held_words() -> None:
    handler, sent = _handler("Buy milk.")
    await handler.review.submit_or_review()
    await handler.review.cancel_pending()
    assert (sent, handler.phase) == ([], "listening")


@pytest.mark.asyncio
async def test_quiet_check_in_still_works() -> None:
    handler, sent = _handler(USER_SILENCE_MARKER)
    await handler.review.submit_or_review()
    assert sent == [USER_SILENCE_MARKER]


@pytest.mark.asyncio
async def test_cleanup_reads_the_words_once_and_never_drops_them(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    read: list[str] = []

    async def cleanup(raw: str, _recent: list, _bot: str | None = None) -> Cleanup:
        read.append(raw)
        return Cleanup(raw, drop=True)

    monkeypatch.setattr("bawthub.utterance_review.clean_transcript", cleanup)
    handler, sent = _handler("Yeah.")
    await handler.review.submit_or_review()
    assert read == []
    handler.chatbot.chat_history[-1]["content"] = "Yeah. Send it."
    await handler.review.submit_or_review()
    assert read == ["Yeah."]
    assert sent == ["Yeah."]


@pytest.mark.asyncio
async def test_a_reread_that_mishears_the_keyword_never_sends_it(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    handler, sent = _handler("Buy milk. Send it.")

    async def reread(last: dict, _text: str) -> str:
        last["content"] = "Buy milk. Sandy."
        return last["content"]

    monkeypatch.setattr(handler.review, "_final_speech_pass", reread)
    await handler.review.submit_or_review()
    assert sent == ["Buy milk."]


@pytest.mark.asyncio
async def test_words_after_the_keyword_keep_the_message_open(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    handler, sent = _handler("Buy milk. Send it.")

    async def cleanup(raw: str, _recent: list, _bot: str | None = None) -> Cleanup:
        await handler.add_chat_message_delta("Wait, and eggs.", "user")
        return Cleanup(raw)

    monkeypatch.setattr("bawthub.utterance_review.clean_transcript", cleanup)
    await handler.review.submit_or_review()
    assert sent == []
    await handler.review.submit_or_review()
    assert (sent, handler.phase) == ([], "review")
    assert _pending(handler)[-1].text == "Buy milk. Wait, and eggs."
