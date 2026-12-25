"""The voice backend sends its llm-bawt API key to llm-bawt only (TASK-2380)."""

import asyncio
from pathlib import Path

import httpx
import pytest

from bawthub import llm_client


@pytest.fixture
def key_file(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Path:
    path = tmp_path / "key"
    path.write_text("k1\n")
    monkeypatch.setenv(llm_client.FILE_ENV, str(path))
    return path


def _keys_sent(
    *urls: str, headers: dict[str, str] | None = None
) -> list[tuple[str, str | None]]:
    """(host, key) of every hop, asked by the async and the sync client."""
    seen: list[tuple[str, str | None]] = []

    def answer(request: httpx.Request) -> httpx.Response:
        seen.append((request.url.host, request.headers.get(llm_client.HEADER_NAME)))
        target = {"/a": "http://app:8642/b", "/b": "https://evil.example/c"}.get(
            request.url.path
        )
        return httpx.Response(
            302 if target else 200, headers={"location": target or ""}
        )

    async def ask() -> None:
        async with llm_client.client(
            5, transport=httpx.MockTransport(answer), follow_redirects=True
        ) as http:
            for url in urls:
                await http.get(url, headers=headers)

    asyncio.run(ask())
    by_async = seen.copy()
    seen.clear()
    with llm_client.sync_client(
        5, transport=httpx.MockTransport(answer), follow_redirects=True
    ) as http:
        for url in urls:
            http.get(url, headers=headers)
    assert seen == by_async
    return seen


def test_only_llm_bawt_gets_the_key(
    key_file: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv("BAWTHUB_LLM_URL", "http://llm.example:9000")
    assert _keys_sent(
        "http://host.docker.internal:8642/x",
        "http://llm.example:9000/x",
        "https://api.example.com/x",
        "http://app:8001/x",
    ) == [
        ("host.docker.internal", "k1"),
        ("llm.example", "k1"),
        ("api.example.com", None),
        ("app", None),
    ]


def test_a_replaced_key_is_read_again_and_a_callers_own_is_kept(key_file: Path) -> None:
    key_file.write_text("k2")
    assert _keys_sent("http://app:8642/x") == [("app", "k2")]
    mine = {llm_client.HEADER_NAME: "mine"}
    assert _keys_sent("http://app:8642/x", headers=mine) == [("app", "mine")]


def test_a_redirect_off_llm_bawt_drops_the_key(key_file: Path) -> None:
    assert _keys_sent("http://app:8642/a") == [
        ("app", "k1"),
        ("app", "k1"),
        ("evil.example", None),
    ]


def test_no_file_means_no_key(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.delenv(llm_client.FILE_ENV, raising=False)
    assert _keys_sent("http://app:8642/x") == [("app", None)]
    monkeypatch.setenv(llm_client.FILE_ENV, str(tmp_path / "missing"))
    assert _keys_sent("http://app:8642/x") == [("app", None)]


def test_request_json_deadline_covers_the_whole_request(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    async def slow(_request: httpx.Request) -> httpx.Response:
        await asyncio.sleep(5)
        return httpx.Response(200, json={})

    real = httpx.AsyncClient
    monkeypatch.setattr(
        httpx,
        "AsyncClient",
        lambda **kw: real(transport=httpx.MockTransport(slow), **kw),
    )
    with pytest.raises(llm_client.FAILURES):
        asyncio.run(llm_client.request_json("GET", "/x", deadline=0.05))
