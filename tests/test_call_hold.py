"""TASK-4807: other bots' messages wait while a call is being talked on."""

import asyncio
from types import SimpleNamespace
from typing import Any

import httpx
import pytest

from bawthub import call_hold
from bawthub.call_hold import HOLD_S, CallHold
from bawthub.handler import BawtHubHandler


@pytest.fixture
def posts(monkeypatch: pytest.MonkeyPatch) -> list[tuple[str, float]]:
    sent: list[tuple[str, float]] = []

    async def post(_method: str, path: str, *, json: dict[str, Any], **_: Any) -> Any:
        assert path == "/v1/internal/live-voice/hold" and json["call_id"]
        sent.append((json["bot_id"], json["seconds"]))
        return {}

    monkeypatch.setattr(call_hold, "request_json", post)
    monkeypatch.setattr(call_hold, "service_headers", dict)
    return sent


def _call(bot: str = "alpha") -> Any:
    call = SimpleNamespace(bot_id=bot, talking=True)
    call.in_conversation = lambda: call.talking
    return call


@pytest.mark.asyncio
async def test_the_bot_is_held_until_the_call_goes_quiet(
    posts: list[tuple[str, float]], monkeypatch: pytest.MonkeyPatch
) -> None:
    call = _call()
    hold = CallHold(call)
    await hold.sync()
    await hold.sync()
    assert posts == [("alpha", HOLD_S)]
    monkeypatch.setattr(call_hold, "RENEW_S", 0)
    hold._renew_at = 0  # pyright: ignore[reportPrivateUsage]
    await hold.sync()
    assert posts == [("alpha", HOLD_S)] * 2
    call.talking = False
    await hold.sync()
    await hold.sync()
    assert posts[2:] == [("alpha", 0)]


@pytest.mark.asyncio
async def test_a_call_moving_on_or_ending_lets_its_bot_go(
    posts: list[tuple[str, float]],
) -> None:
    call = _call()
    hold = CallHold(call)
    await hold.sync()
    call.bot_id = "beta"
    await hold.sync()
    assert posts == [("alpha", HOLD_S), ("alpha", 0), ("beta", HOLD_S)]
    hold.close()
    await asyncio.sleep(0)
    assert posts[3:] == [("beta", 0)]


@pytest.mark.asyncio
async def test_a_failed_hold_is_tried_again_soon(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    async def fails(*_a: Any, **_k: Any) -> Any:
        raise httpx.ConnectError("down")

    monkeypatch.setattr(call_hold, "request_json", fails)
    monkeypatch.setattr(call_hold, "RETRY_S", -1e9)
    hold = CallHold(_call())
    await hold.sync()
    assert hold._renew_at < 0  # pyright: ignore[reportPrivateUsage]


@pytest.mark.asyncio
async def test_the_conversation_lasts_until_nobody_spoke_for_a_while() -> None:
    handler = BawtHubHandler()
    now = [100.0]
    handler.playback_clock = lambda: now[0]
    handler._last_talk = 100.0  # pyright: ignore[reportPrivateUsage]
    assert not handler.in_conversation()  # nobody is connected yet
    handler.bot_id = "alpha"
    assert handler.in_conversation()
    now[0] += 16
    assert not handler.in_conversation()
    handler.reply.audio_end = 110.0  # the bot was still talking then
    assert handler.in_conversation()
    now[0] += 10
    assert not handler.in_conversation()
    await handler.add_chat_message_delta("So", "user")
    assert handler.in_conversation()
    handler.paused = True  # words left unsent in a muted call hold nothing
    assert not handler.in_conversation()
    handler.reply.over = False  # they wait for an answer, however long it takes
    now[0] += 600
    assert handler.in_conversation()
