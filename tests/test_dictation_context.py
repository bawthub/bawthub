"""TASK-3800: chat dictation gets the context a call's final wording gets."""

import asyncio

import httpx
import numpy as np
import pytest

from bawthub import stt_final_pass
from bawthub.stt import dictation_context, dictation_route
from bawthub.stt.dictation_context import ChatContext, from_messages
from bawthub.transcript_cleanup import Cleanup

HISTORY = [
    {"role": "assistant", "content": "The panel is live."},
    {"role": "tool", "content": "exit 0"},
    {"role": "user", "content": "Thanks."},
    {"role": "assistant", "content": "  "},
    {"role": "user", "content": "One more thing."},
]


def test_context_is_the_last_reply_and_last_two_messages() -> None:
    context = from_messages("helper", HISTORY)
    assert context.last_reply == "The panel is live."
    assert [m["content"] for m in context.recent] == ["Thanks.", "One more thing."]
    assert from_messages("helper", None) == ChatContext("helper")


def _serve(monkeypatch: pytest.MonkeyPatch, handler: object) -> None:
    real = httpx.AsyncClient
    monkeypatch.setattr(
        dictation_context.httpx,
        "AsyncClient",
        lambda **kw: real(transport=httpx.MockTransport(handler), **kw),  # type: ignore[arg-type]
    )
    monkeypatch.setattr(dictation_context, "read_service_token", lambda: "test")


def test_load_reads_the_open_thread(monkeypatch: pytest.MonkeyPatch) -> None:
    seen: list[dict[str, str]] = []

    def answer(request: httpx.Request) -> httpx.Response:
        seen.append(dict(request.url.params))
        return httpx.Response(200, json={"messages": HISTORY})

    _serve(monkeypatch, answer)
    context = asyncio.run(dictation_context.load("helper", "sam", "thread-1"))
    assert context.last_reply == "The panel is live."
    assert seen == [
        {"bot_id": "helper", "limit": "6", "user_id": "sam", "session_id": "thread-1"}
    ]


def test_dictation_works_without_a_chat_or_history(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    calls: list[httpx.Request] = []

    def refuse(request: httpx.Request) -> httpx.Response:
        calls.append(request)
        return httpx.Response(500)

    _serve(monkeypatch, refuse)
    assert asyncio.run(dictation_context.load(None)) == ChatContext()
    assert not calls
    assert asyncio.run(dictation_context.load("helper")) == ChatContext("helper")


def test_final_wording_gets_the_context(monkeypatch: pytest.MonkeyPatch) -> None:
    seen: dict[str, object] = {}

    async def reread(audio: np.ndarray, raw: str, **kw: object) -> None:
        seen["last_reply"] = kw["last_reply"]

    async def clean(
        text: str, recent: list[dict[str, str]], bot_id: str | None = None
    ) -> Cleanup:
        seen.update(recent=recent, bot_id=bot_id)
        return Cleanup(text)

    async def settings() -> stt_final_pass.Settings:
        return stt_final_pass.Settings(True, ())

    monkeypatch.setattr(stt_final_pass, "reread", reread)
    monkeypatch.setattr(stt_final_pass, "settings", settings)
    monkeypatch.setattr(dictation_route, "clean_transcript", clean)
    context = from_messages("helper", HISTORY)
    clip = dictation_route.DictationClip()
    asyncio.run(dictation_route.final_text("move the panel", clip, context))
    assert seen == {
        "last_reply": "The panel is live.",
        "recent": context.recent,
        "bot_id": "helper",
    }
