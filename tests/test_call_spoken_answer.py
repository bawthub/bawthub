import asyncio

import httpx
import pytest

from bawthub.llm import spoken_answer as sa


def test_last_user_text_and_guards() -> None:
    msgs = [
        {"role": "user", "content": "a"},
        {"role": "assistant", "content": "b"},
        {"role": "user", "content": "the second"},
    ]
    assert sa.last_user_text(msgs) == "the second"
    assert (
        asyncio.run(
            sa.answer_spoken(
                "http://x", None, bot=None, user_id="u", text="hi", question_id="q"
            )
        )
        is None
    )
    assert (
        asyncio.run(
            sa.answer_spoken(
                "http://x", None, bot="b", user_id="u", text="x" * 201, question_id="q"
            )
        )
        is None
    )


def test_answer_and_failure(monkeypatch: pytest.MonkeyPatch) -> None:
    replies = iter(
        [
            httpx.Response(
                200, json={"answered": True, "label": "Yes", "question_id": "q"}
            ),
            httpx.Response(200, json={"answered": False}),
        ]
    )
    real = httpx.AsyncClient
    monkeypatch.setattr(
        sa.httpx,
        "AsyncClient",
        lambda **kw: real(transport=httpx.MockTransport(lambda r: next(replies)), **kw),
    )
    got = asyncio.run(
        sa.answer_spoken(
            "http://x/v1", "k", bot="b", user_id="u", text="yes", question_id="q"
        )
    )
    assert got and got["label"] == "Yes"
    assert (
        asyncio.run(
            sa.answer_spoken(
                "http://x/v1", "k", bot="b", user_id="u", text="hello", question_id="q"
            )
        )
        is None
    )


def test_no_question_read_aloud_means_no_lookup() -> None:
    assert (
        asyncio.run(
            sa.answer_spoken(
                "http://x", None, bot="b", user_id="u", text="yes", question_id=None
            )
        )
        is None
    )
