"""Barge-in regression: interrupt_bot runs on the real handler after FastRTC removal."""

import numpy as np
import pytest

from bawthub import openai_realtime_api_events as ora
from bawthub.handler import BawtHubHandler


@pytest.mark.asyncio
async def test_interrupt_bot_clears_output_and_releases_turn(
    monkeypatch: pytest.MonkeyPatch,
):
    handler = BawtHubHandler()
    monkeypatch.setattr(handler.chatbot, "conversation_state", lambda: "bot_speaking")
    handler.chatbot.chat_history = [
        {"role": "user", "content": "hi"},
        {"role": "assistant", "content": "hello there"},
    ]
    stale = np.ones(4, dtype=np.float32)
    await handler.output_queue.put((24000, stale))
    handler.turn_in_flight = True

    await handler.interrupt_bot()

    items = []
    while not handler.output_queue.empty():
        items.append(handler.output_queue.get_nowait())
    assert not any(isinstance(item, tuple) and item[1] is stale for item in items)
    assert isinstance(items[-1], ora.BawtHubInterruptedByVAD)
    assert handler.turn_in_flight is False
