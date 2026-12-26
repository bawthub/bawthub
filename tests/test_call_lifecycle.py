"""A call survives overlapping interruptions and an STT restart, sends nothing
after a hang-up, and says why when it can't go on."""

import asyncio
from types import SimpleNamespace
from typing import Any, cast
from unittest.mock import AsyncMock

import msgpack
import numpy as np
import pytest
import websockets
from fastapi import WebSocket

import bawthub.main_websocket as ws
import bawthub.openai_realtime_api_events as ora
import bawthub.service_discovery as discovery
from bawthub.constants import SAMPLE_RATE, SAMPLES_PER_FRAME
from bawthub.exceptions import (
    MissingServiceUnavailable,
    WebSocketClosedError,
)
from bawthub.handler import BawtHubHandler
from bawthub.quest_manager import Quest, QuestManager
from bawthub.stt.speech_to_text import SpeechToText

QUIET = np.zeros((1, SAMPLES_PER_FRAME), dtype=np.int16)


def drain(handler: BawtHubHandler) -> list[Any]:
    out: list[Any] = []
    while not handler.output_queue.empty():
        out.append(handler.output_queue.get_nowait())
    return out


class FakeStt:
    """Yields nothing until dropped, then ends as a restarting server does."""

    provider = "moshi"
    delay_sec = 0.5
    current_time = 0.0
    received_words = 0
    last_step_at = None

    def __init__(self) -> None:
        self.sent_samples = 0
        self.pause_prediction = SimpleNamespace(value=1.0)
        self.dropped = asyncio.Event()
        self.shutdown = AsyncMock()

    async def send_audio(self, audio: np.ndarray) -> None:
        if self.dropped.is_set():
            raise websockets.ConnectionClosedError(None, None)
        self.sent_samples += len(audio)

    async def __aiter__(self):
        await self.dropped.wait()
        return
        yield


@pytest.mark.asyncio
async def test_two_interruptions_at_once_end_one_reply() -> None:
    handler = BawtHubHandler()
    handler.chatbot.chat_history = [
        {"role": "user", "content": "hi"},
        {"role": "assistant", "content": "hello there"},
    ]
    handler.reply.over = False
    async with handler.quest_manager:
        await asyncio.gather(handler.stop_talking(), handler.interrupt_bot())
    events = [e for e in drain(handler) if isinstance(e, ora.BawtHubInterruptedByVAD)]
    assert len(events) == 1
    assert handler.chatbot.conversation_state() == "waiting_for_user"
    assert handler.turn_in_flight is False


@pytest.mark.asyncio
async def test_hanging_up_just_after_speaking_sends_nothing(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    handler = BawtHubHandler()
    handler.review.seconds = 0
    handler.chatbot.chat_history = [{"role": "user", "content": "send this"}]
    reading, generate = asyncio.Event(), AsyncMock()
    monkeypatch.setattr(handler, "_generate_response_task", generate)

    async def slow_pass(_last: dict, text: str) -> str:
        reading.set()
        await asyncio.sleep(0.02)
        return text

    monkeypatch.setattr(handler.review, "_final_speech_pass", slow_pass)
    async with handler.quest_manager:
        handler.review.submit_task = asyncio.create_task(  # pyright: ignore[reportPrivateUsage]
            handler.review.submit_or_review()  # pyright: ignore[reportPrivateUsage]
        )
        await reading.wait()
        await handler.cleanup()
        await asyncio.sleep(0.05)
        assert await handler.generate_response() is False  # pyright: ignore[reportPrivateUsage]
    generate.assert_not_called()


@pytest.mark.asyncio
async def test_a_closed_quest_manager_takes_no_more_work() -> None:
    ran: list[bool] = []

    async def run() -> None:
        ran.append(True)

    manager = QuestManager()
    async with manager:
        pass
    with pytest.raises(WebSocketClosedError):
        await manager.add(Quest.from_run_step("late", run))
    await asyncio.sleep(0)
    assert ran == []


@pytest.mark.asyncio
@pytest.mark.parametrize("noticed_by", ["reader", "sender"])
async def test_stt_restart_reconnects_the_call(
    monkeypatch: pytest.MonkeyPatch, noticed_by: str
) -> None:
    handler = BawtHubHandler()
    old, fresh = FakeStt(), FakeStt()
    connect = AsyncMock(side_effect=[old, OSError("still starting"), fresh])
    monkeypatch.setattr("bawthub.stt_link.connect_stt", connect)
    monkeypatch.setattr("bawthub.stt_link.STT_LOST_RETRY_SEC", 0.01)
    if noticed_by == "sender":
        monkeypatch.setattr(handler, "stt_loop", AsyncMock())

    async with handler.quest_manager:
        await handler.start_up()
        old.dropped.set()
        if noticed_by == "sender":
            await handler.receive((SAMPLE_RATE, QUIET))
        for _ in range(100):
            await asyncio.sleep(0.005)
            if handler.stt_link.stt is cast(Any, fresh):
                break
        assert handler.stt_link.stt is cast(Any, fresh)
        await handler.receive((SAMPLE_RATE, QUIET))
        assert fresh.sent_samples == SAMPLES_PER_FRAME
        warnings = [e for e in drain(handler) if isinstance(e, ora.Error)]
        assert [w.error.type for w in warnings] == ["warning"]
        await handler.cleanup()


@pytest.mark.asyncio
async def test_words_already_heard_are_sent_when_the_stt_drops_mid_flush(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    handler = BawtHubHandler()
    stt = FakeStt()
    monkeypatch.setattr(
        "bawthub.stt_link.connect_stt", AsyncMock(side_effect=[stt, OSError("down")])
    )
    submit = AsyncMock()
    monkeypatch.setattr(handler.review, "submit_or_review", submit)
    async with handler.quest_manager:
        await handler.stt_link.start_up()
        handler.stt_link.end_of_flush_time = 99.0
        stt.dropped.set()
        await asyncio.sleep(0.05)
        submit.assert_awaited_once()
        assert handler.stt_link.end_of_flush_time is None
        await handler.cleanup()


@pytest.mark.asyncio
async def test_an_stt_that_never_returns_ends_the_call_with_a_reason(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    handler = BawtHubHandler()
    stt = FakeStt()
    monkeypatch.setattr(
        "bawthub.stt_link.connect_stt", AsyncMock(side_effect=[stt, OSError("down")])
    )
    monkeypatch.setattr("bawthub.stt_link.STT_LOST_GIVE_UP_SEC", 0)
    async with handler.quest_manager:
        await handler.stt_link.start_up()
        stt.dropped.set()
        with pytest.raises(MissingServiceUnavailable):
            await asyncio.wait_for(handler.quest_manager.wait(), 2)


@pytest.mark.asyncio
async def test_unreachable_service_is_named_not_internal(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    class Down:
        def __init__(self, _url: str) -> None:
            pass

        async def start_up(self) -> None:
            raise ConnectionRefusedError("refused")

    monkeypatch.setattr(
        discovery, "get_instances", AsyncMock(return_value=["ws://stt.invalid"])
    )
    with pytest.raises(MissingServiceUnavailable) as caught:
        await discovery.find_instance("stt", Down)

    socket = SimpleNamespace(send_text=AsyncMock(), close=AsyncMock())
    await ws._report_websocket_exception(  # pyright: ignore[reportPrivateUsage]
        cast(WebSocket, socket), caught.value
    )
    reason = socket.close.await_args.kwargs["reason"]
    assert reason.startswith("Speech recognition can't be reached")
    assert len(reason.encode()) <= 123


@pytest.mark.asyncio
async def test_a_down_model_server_ends_the_call_with_a_short_reason(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(
        ws,
        "get_health",
        AsyncMock(return_value=SimpleNamespace(realtime_ready=False, stt_up=True)),
    )
    with pytest.raises(MissingServiceUnavailable) as caught:
        await ws._run_route(  # pyright: ignore[reportPrivateUsage]
            cast(WebSocket, SimpleNamespace()), cast(BawtHubHandler, None), "call"
        )
    assert caught.value.service == "llm"


@pytest.mark.asyncio
async def test_a_call_that_fails_its_opening_check_leaves_no_stt_open(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    dials: list[Any] = []
    still_open: set[Any] = set()

    async def serve(client: websockets.ServerConnection) -> None:
        dials.append(client)
        still_open.add(client)
        await client.send(msgpack.packb({"type": "Ready"}))
        try:
            async for _ in client:
                pass
        finally:
            still_open.discard(client)

    # The real client: its close waits for the reader, which then sees a lost STT.
    async with websockets.serve(serve, "127.0.0.1", 0) as server:
        port = next(iter(server.sockets)).getsockname()[1]

        async def connect() -> SpeechToText:
            stt = SpeechToText(f"ws://127.0.0.1:{port}", provider="moshi")
            await stt.start_up()
            return stt

        monkeypatch.setattr("bawthub.stt_link.connect_stt", connect)
        monkeypatch.setattr(
            ws,
            "get_health",
            AsyncMock(return_value=SimpleNamespace(realtime_ready=False, stt_up=True)),
        )
        socket = SimpleNamespace(
            accept=AsyncMock(),
            send_text=AsyncMock(),
            close=AsyncMock(),
            query_params={},
        )
        await asyncio.wait_for(ws.websocket_route(cast(WebSocket, socket)), 5)
        await asyncio.sleep(0.2)  # a redial would land after the route returned
        assert (len(dials), len(still_open)) == (1, 0)
    assert "can't be reached" in socket.close.await_args.kwargs["reason"]


@pytest.mark.asyncio
async def test_hanging_up_as_the_stt_drops_does_not_redial(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    connect = AsyncMock(side_effect=[FakeStt(), OSError("down")])
    monkeypatch.setattr("bawthub.stt_link.connect_stt", connect)
    handler = BawtHubHandler()
    async with handler:
        await handler.start_up()
        handler.stt_link.lost(cast(Any, handler.stt_link.stt))  # pyright: ignore[reportPrivateUsage]
        await asyncio.wait_for(handler.cleanup(), 1)
    assert connect.await_count == 1


@pytest.mark.asyncio
async def test_a_reconnect_the_ended_call_cannot_take_is_closed(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(
        "bawthub.stt_link.connect_stt", AsyncMock(return_value=FakeStt())
    )
    handler, fresh = BawtHubHandler(), FakeStt()
    async with handler:
        await handler.start_up()
    with pytest.raises(WebSocketClosedError):
        await handler.stt_link._swap(cast(Any, fresh))  # pyright: ignore[reportPrivateUsage]
    fresh.shutdown.assert_awaited_once()


@pytest.mark.asyncio
async def test_a_caller_past_the_limit_is_told_at_once(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(ws, "SEMAPHORE", asyncio.Semaphore(0))
    socket = SimpleNamespace(
        accept=AsyncMock(),
        send_text=AsyncMock(),
        close=AsyncMock(),
        query_params={"page": "new"},
    )
    await asyncio.wait_for(ws.websocket_route(cast(WebSocket, socket)), 1)
    socket.accept.assert_awaited_once()
    assert "Too many people" in socket.send_text.await_args.args[0]
    assert "Too many people" in socket.close.await_args.kwargs["reason"]
    # TASK-4199: the page doesn't redial after this code.
    assert socket.close.await_args.kwargs["code"] == 1013


@pytest.mark.asyncio
async def test_a_redial_takes_its_dropped_calls_place_on_a_full_server(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    places = asyncio.Semaphore(1)
    monkeypatch.setattr(ws, "SEMAPHORE", places)
    socket = SimpleNamespace(
        accept=AsyncMock(side_effect=RuntimeError("far enough")),
        send_text=AsyncMock(),
        close=AsyncMock(),
        query_params={"page": "page"},
    )
    task = asyncio.current_task()
    assert task is not None
    await places.acquire()
    dropped = ws.voice_sessions.connect(task, page_id="page")
    route = asyncio.create_task(ws.websocket_route(cast(WebSocket, socket)))
    await asyncio.wait_for(ws.voice_sessions.wait_replaced(dropped), 1)
    socket.accept.assert_not_awaited()
    ws.voice_sessions.disconnect(dropped)
    places.release()
    await asyncio.wait_for(route, 1)
    socket.accept.assert_awaited_once()
