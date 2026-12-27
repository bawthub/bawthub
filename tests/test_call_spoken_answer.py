import asyncio

import httpx
import pytest

from bawthub import llm_client
from bawthub.llm import spoken_answer as sa


def test_last_user_text_and_guards() -> None:
    msgs = [
        {"role": "user", "content": "a"},
        {"role": "assistant", "content": "b"},
        {"role": "user", "content": "the second"},
    ]
    assert sa.last_user_text(msgs) == "the second"
    assert (
        asyncio.run(sa.answer_spoken(bot=None, user_id="u", text="hi", question_id="q"))
        is None
    )
    assert (
        asyncio.run(
            sa.answer_spoken(bot="b", user_id="u", text="x" * 201, question_id="q")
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
        httpx,
        "AsyncClient",
        lambda **kw: real(transport=httpx.MockTransport(lambda r: next(replies)), **kw),
    )
    got = asyncio.run(
        sa.answer_spoken(bot="b", user_id="u", text="yes", question_id="q")
    )
    assert got and got["label"] == "Yes"
    assert (
        asyncio.run(
            sa.answer_spoken(bot="b", user_id="u", text="hello", question_id="q")
        )
        is None
    )


def test_the_words_are_sent_only_once_the_check_carried_them(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    told: list[str] = []

    async def ask(port: int) -> None:
        monkeypatch.setattr(llm_client, "LLM_SERVER", f"http://127.0.0.1:{port}")
        await sa.answer_spoken(
            bot="b",
            user_id="u",
            text="yes",
            question_id="q",
            on_sent=lambda: told.append("sent"),
        )

    async def answer(reader: asyncio.StreamReader, writer: asyncio.StreamWriter):
        await reader.readuntil(b"\r\n\r\n")
        writer.write(b"HTTP/1.1 200 OK\r\nContent-Length: 2\r\n\r\n{}")
        await writer.drain()
        writer.close()

    async def run() -> None:
        server = await asyncio.start_server(answer, "127.0.0.1", 0)
        port = server.sockets[0].getsockname()[1]
        await ask(port)
        assert told == ["sent"]
        server.close()
        await server.wait_closed()
        await ask(port)  # refused: nothing carried them
        assert told == ["sent"]

    asyncio.run(run())


def test_no_question_read_aloud_means_no_lookup() -> None:
    assert (
        asyncio.run(
            sa.answer_spoken(bot="b", user_id="u", text="yes", question_id=None)
        )
        is None
    )
