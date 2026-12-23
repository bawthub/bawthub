"""TASK-3562: turns waiting behind the spoken reply are announced to the page."""

import asyncio
import json
from collections.abc import Callable, Coroutine
from types import SimpleNamespace
from typing import Any, cast

import pytest

from bawthub.tts import chat_tts_driver as driver


def _sse(*events: dict) -> list[str]:
    lines = ["event: hello", "data: {}", ""]
    for event in events:
        lines += ["event: event", f"data: {json.dumps(event)}", ""]
    return lines


class _Stream:
    def __init__(self, lines: list[str]) -> None:
        self.lines = lines

    async def __aenter__(self):
        return self

    async def __aexit__(self, *exc: Any) -> None:
        return None

    def raise_for_status(self) -> None:
        return None

    async def aiter_lines(self):
        for line in self.lines:
            await asyncio.sleep(0)
            yield line


class _Client:
    lines: list[str] = []

    def __init__(self, **_: Any) -> None:
        pass

    async def __aenter__(self):
        return self

    async def __aexit__(self, *exc: Any) -> None:
        return None

    def stream(self, *_: Any, **__: Any) -> _Stream:
        return _Stream(self.lines)


def _run(
    monkeypatch: pytest.MonkeyPatch,
    events: list[dict],
    handle: Callable[..., Coroutine[Any, Any, None]],
) -> list[dict]:
    sent: list[dict] = []

    async def send_json(_ws: Any, _lock: Any, payload: dict) -> None:
        sent.append(payload)

    _Client.lines = _sse(*events)
    monkeypatch.setattr(driver.httpx, "AsyncClient", _Client)
    monkeypatch.setattr(driver, "_send_json", send_json)
    monkeypatch.setattr(driver, "_handle_event", handle)
    current: dict[str, Any] = {"synth": None}

    async def main() -> None:
        sse_loop = cast(
            Callable[..., Coroutine[Any, Any, None]], vars(driver)["_sse_loop"]
        )
        await sse_loop(
            websocket=None,
            send_lock=asyncio.Lock(),
            bot_id="snark",
            user_id="u",
            voice="v",
            chat_gain=1.0,
            template=None,
            engine_voice="v",
            opus_writer=None,
            seq_box=[0],
            current=current,
            cancel_current=lambda: asyncio.sleep(0),
        )

    asyncio.run(main())
    return [p for p in sent if p["type"] != "ready"]


def test_turns_behind_the_spoken_reply_are_announced_then_withdrawn(
    monkeypatch: pytest.MonkeyPatch,
):
    async def handle(event: dict, **kw: Any) -> None:
        current = kw["current"]
        if event["_type"] == "turn_start":
            if event["turn_id"] == "t1":
                current["synth"] = SimpleNamespace(
                    turn_id="t1", waiting_for_stream=False
                )
                await asyncio.sleep(0.05)  # speaking: later events queue up
            elif event["turn_id"] == "t2":
                current["synth"] = SimpleNamespace(turn_id="t2")
            else:
                current["synth"] = None  # t3 went to another page

    sent = _run(
        monkeypatch,
        [
            {"_type": "turn_start", "turn_id": "t1"},
            {"_type": "turn_start", "turn_id": "t2"},
            {"_type": "turn_start", "turn_id": "t3"},
            {"_type": "turn_start", "turn_id": "t4", "speak": False},
        ],
        handle,
    )
    assert sent == [
        {"type": "turn_pending", "turn_id": "t2"},
        {"type": "turn_pending", "turn_id": "t3"},
        {"type": "turn_pending_end", "turn_id": "t3"},
    ]


def test_an_idle_connection_announces_nothing(monkeypatch: pytest.MonkeyPatch):
    async def handle(event: dict, **kw: Any) -> None:
        kw["current"]["synth"] = None

    sent = _run(monkeypatch, [{"_type": "turn_start", "turn_id": "t1"}], handle)
    assert sent == []


def test_a_handler_failure_still_ends_the_loop(monkeypatch: pytest.MonkeyPatch):
    async def handle(event: dict, **kw: Any) -> None:
        raise RuntimeError("socket gone")

    with pytest.raises(RuntimeError, match="socket gone"):
        _run(monkeypatch, [{"_type": "turn_start", "turn_id": "t1"}], handle)
