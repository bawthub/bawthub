import asyncio
import os
from collections.abc import Iterator
from typing import TYPE_CHECKING

import pytest

if TYPE_CHECKING:
    import httpx

# Tests create throwaway repos. With these inherited from a hook or a shell,
# `git init` and `git commit` there would write to the caller's repo instead.
for _name in ("GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_COMMON_DIR"):
    os.environ.pop(_name, None)

# No test reaches a live llm-bawt on this machine: constants.py reads this at
# import and falls back to localhost:8642. Nothing listens on port 9.
os.environ["BAWTHUB_LLM_URL"] = "http://127.0.0.1:9"


@pytest.fixture(autouse=True)
def ensure_event_loop():
    """Guarantee a current event loop for every test.

    `BawtHubHandler()` construction touches `asyncio.get_event_loop()` in a
    synchronous context (via `timer.Stopwatch`). On Python 3.12 that raises
    once any prior test has called `asyncio.run()`, because `asyncio.run()`
    resets the global loop to `None` on exit. Setting a fresh loop before each
    test makes the suite order-independent.
    """
    loop = asyncio.new_event_loop()
    asyncio.set_event_loop(loop)
    try:
        yield
    finally:
        loop.close()


@pytest.fixture(autouse=True)
def no_call_replies_left() -> Iterator[None]:
    """No test inherits a reply another test's call held or gave back.

    Tests share ids like "m1", so chat voice would leave that reply to a call.
    """
    yield
    from bawthub.tts import call_turns, held_turns

    for name in ("_call_messages", "_moved_on", "_released"):
        vars(call_turns)[name].clear()
    vars(held_turns)["_HELD"].clear()


@pytest.fixture(autouse=True)
def calls_read_no_events(monkeypatch: pytest.MonkeyPatch) -> None:
    """A test's call never opens llm-bawt's event stream by itself (TASK-4440)."""
    from bawthub.tts import call_follow

    monkeypatch.setattr(call_follow, "follow_call", lambda _user, _bot: None)


class FakeHfEmbeddings:
    """Stands in for the HF repo the Moshi embedding check asks (TASK-1791).

    Every embedding exists unless listed in `missing`; `down` simulates an
    unreachable HF. Goes through the real MoshiEmbeddingIndex probe logic.
    """

    def __init__(self) -> None:
        self.missing: set[str] = set()
        self.down = False
        self.requests: list[str] = []

    def handler(self, request: "httpx.Request") -> "httpx.Response":
        import httpx

        from bawthub.tts.moshi_embeddings import MOSHI_EMBEDDING_SUFFIX

        self.requests.append(str(request.url))
        if self.down:
            raise httpx.ConnectError("hf down", request=request)
        path = request.url.path.split("/resolve/main/", 1)[1]
        voice = path.removesuffix(MOSHI_EMBEDDING_SUFFIX)
        return httpx.Response(404 if voice in self.missing else 302)


@pytest.fixture(autouse=True)
def hf_embeddings() -> Iterator[FakeHfEmbeddings]:
    """No unit test reaches HuggingFace for Moshi embedding checks."""
    import httpx

    from bawthub.tts import moshi_embeddings

    fake = FakeHfEmbeddings()
    moshi_embeddings.set_embedding_index(
        moshi_embeddings.MoshiEmbeddingIndex(
            client_factory=lambda: httpx.AsyncClient(
                transport=httpx.MockTransport(fake.handler)
            ),
            pins=lambda: None,
        )
    )
    yield fake
    moshi_embeddings.set_embedding_index(None)


@pytest.fixture(autouse=True)
def no_transcript_cleanup(monkeypatch: pytest.MonkeyPatch) -> None:
    """No unit test reaches the live cleanup route (TASK-3031); words pass as heard.

    Tests of the cleanup itself set their own fake over this one.
    """
    from bawthub.transcript_cleanup import Cleanup

    async def as_heard(text: str, *_args: object, **_kwargs: object) -> Cleanup:
        return Cleanup(text)

    monkeypatch.setattr("bawthub.utterance_review.clean_transcript", as_heard)


@pytest.fixture(autouse=True)
def bots_exist(monkeypatch: pytest.MonkeyPatch) -> None:
    """No unit test asks llm-bawt whether a call's bot exists (TASK-3317).

    Tests of that check set their own fake over this one.
    """
    from bawthub import main_websocket, voice_sessions

    async def known(_bot_id: str) -> dict[str, list[str]]:
        return {"tags": []}

    monkeypatch.setattr(main_websocket, "call_bot_profile", known)
    monkeypatch.setattr(voice_sessions, "call_bot_profile", known)
