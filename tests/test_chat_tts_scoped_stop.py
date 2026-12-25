"""TASK-3492: a stop frame naming a turn cancels only that turn."""

import asyncio
import json
from types import SimpleNamespace
from typing import Any

from bawthub.tts import chat_tts_driver


class _Socket:
    def __init__(self, frames: list[dict[str, Any]]) -> None:
        self._frames = [json.dumps(f) for f in frames]

    async def receive_text(self) -> str:
        if not self._frames:
            raise asyncio.CancelledError
        return self._frames.pop(0)


def _run(frames: list[dict[str, Any]], current_turn: str | None) -> int:
    cancels = [0]

    async def cancel() -> None:
        cancels[0] += 1

    conn: Any = SimpleNamespace(
        websocket=_Socket(frames),
        user_id="u",
        bot_id="b",
        speaking=SimpleNamespace(turn_id=current_turn, synth=SimpleNamespace())
        if current_turn
        else None,
        cancel_current=cancel,
    )

    async def main() -> None:
        try:
            await chat_tts_driver._receive_loop(conn)  # pyright: ignore[reportPrivateUsage]
        except asyncio.CancelledError:
            pass

    asyncio.run(main())
    return cancels[0]


def test_stop_for_current_turn_cancels() -> None:
    assert _run([{"type": "stop", "turn_id": "B"}], "B") == 1


def test_stop_for_other_turn_is_ignored() -> None:
    assert _run([{"type": "stop", "turn_id": "A"}], "B") == 0


def test_stop_with_turn_id_and_no_current_is_ignored() -> None:
    assert _run([{"type": "stop", "turn_id": "A"}], None) == 0


def test_unscoped_stop_keeps_old_behaviour() -> None:
    assert _run([{"type": "stop"}], "B") == 1
