"""A restart status read can wait for the restart to end (TASK-2109)."""

# The test seeds and cleans the in-process restart registry directly.
# pyright: reportPrivateUsage=false

import asyncio
import time

import httpx
import pytest

from bawthub import main_websocket as ws


@pytest.fixture
def anyio_backend() -> str:
    return "asyncio"


def _client() -> httpx.AsyncClient:
    return httpx.AsyncClient(
        transport=httpx.ASGITransport(app=ws.app), base_url="http://test"
    )


@pytest.mark.anyio
async def test_wait_returns_when_the_restart_ends() -> None:
    op = {"id": "op-wait", "status": "running", "message": None}
    ws._tts_restart_operations["op-wait"] = op

    async def finish() -> None:
        await asyncio.sleep(0.2)
        op["status"] = "completed"

    ws._tts_restart_tasks["op-wait"] = asyncio.create_task(finish())
    try:
        async with _client() as client:
            started = time.monotonic()
            response = await client.get(
                "/v1/tts/admin/restart/op-wait", params={"wait": 10}
            )
            elapsed = time.monotonic() - started
        assert response.json()["status"] == "completed"
        assert 0.15 <= elapsed < 5
    finally:
        ws._tts_restart_operations.pop("op-wait", None)
        ws._tts_restart_tasks.pop("op-wait", None)


@pytest.mark.anyio
async def test_without_wait_or_after_the_wait_it_answers_with_the_current_state() -> (
    None
):
    op = {"id": "op-slow", "status": "running", "message": None}
    ws._tts_restart_operations["op-slow"] = op
    ws._tts_restart_tasks["op-slow"] = asyncio.create_task(asyncio.sleep(30))
    try:
        async with _client() as client:
            assert (await client.get("/v1/tts/admin/restart/op-slow")).json()[
                "status"
            ] == "running"
            started = time.monotonic()
            held = await client.get(
                "/v1/tts/admin/restart/op-slow", params={"wait": 0.2}
            )
            assert held.json()["status"] == "running"
            assert time.monotonic() - started < 5
        assert not ws._tts_restart_tasks["op-slow"].cancelled(), (
            "the restart itself is never cancelled"
        )
    finally:
        ws._tts_restart_operations.pop("op-slow", None)
        ws._tts_restart_tasks.pop("op-slow").cancel()
