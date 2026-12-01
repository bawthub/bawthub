"""Owner cloning setup routes on the voice backend (TASK-2664); Pocket is mocked."""

import json
from collections.abc import AsyncIterator, Callable

import httpx
import numpy as np
import pytest
from fastapi import FastAPI

from bawthub.tts import cloning_setup, pocket_admin
from bawthub.tts.settings.admin_routes import router
from bawthub.tts.settings.store import MemoryRepository, TtsSettingsStore, set_store

BASE = "/v1/tts/admin/pocket/cloning"
TOKEN = "hf_" + "y" * 34
STATUS = {
    "mode": "preset",
    "token_present": False,
    "cloning_available": False,
    "alba_ready": True,
    "loading": None,
    "downloaded_bytes": None,
    "total_bytes": None,
    "error": None,
}


@pytest.fixture
def anyio_backend() -> str:
    return "asyncio"


@pytest.fixture
async def client(monkeypatch: pytest.MonkeyPatch) -> AsyncIterator[httpx.AsyncClient]:
    set_store(TtsSettingsStore(MemoryRepository()))
    marks: list[int] = []

    async def mark() -> None:
        marks.append(1)

    monkeypatch.setattr(cloning_setup, "mark_changed", mark)
    monkeypatch.setattr(cloning_setup, "follow_switch", lambda: None)
    app = FastAPI()
    app.include_router(router)
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app), base_url="http://test"
    ) as value:
        value.marks = marks  # type: ignore[attr-defined]
        yield value
    set_store(None)


def worker(
    monkeypatch: pytest.MonkeyPatch, handler: Callable[[httpx.Request], httpx.Response]
) -> None:
    monkeypatch.setattr(
        pocket_admin,
        "pocket_client",
        lambda: httpx.AsyncClient(
            transport=httpx.MockTransport(handler), base_url="http://worker"
        ),
    )


@pytest.mark.anyio
async def test_status_maps_pocket_and_reports_missing_pocket(
    client: httpx.AsyncClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    worker(
        monkeypatch,
        lambda r: httpx.Response(
            200,
            json={
                **STATUS,
                "loading": "cloning",
                "downloaded_bytes": 10,
                "total_bytes": 40,
            },
        ),
    )
    body = (await client.get(BASE)).json()
    assert body["pocket_installed"] and body["mode"] == "preset"
    assert body["download"] == {
        "state": "downloading",
        "bytes": 10,
        "total": 40,
        "error": None,
    }

    def down(_r: httpx.Request) -> httpx.Response:
        raise httpx.ConnectError("no pocket")

    worker(monkeypatch, down)
    body = (await client.get(BASE)).json()
    assert body["pocket_installed"] is False and body["mode"] is None


@pytest.mark.anyio
@pytest.mark.parametrize(
    ("reason", "status"),
    [("invalid_token", 422), ("terms_not_accepted", 422), ("network", 502)],
)
async def test_token_failures_are_distinct_and_never_echo(
    client: httpx.AsyncClient, monkeypatch: pytest.MonkeyPatch, reason: str, status: int
) -> None:
    worker(
        monkeypatch, lambda r: httpx.Response(200, json={"ok": False, "reason": reason})
    )
    response = await client.post(f"{BASE}/token", json={"token": TOKEN})
    assert response.status_code == status
    assert response.json() == {"result": reason}
    assert client.marks == []  # type: ignore[attr-defined]


@pytest.mark.anyio
async def test_good_token_goes_only_to_pocket_and_marks(
    client: httpx.AsyncClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    seen: list[dict] = []

    def handler(request: httpx.Request) -> httpx.Response:
        seen.append({"path": request.url.path, "body": json.loads(request.content)})
        return httpx.Response(200, json={"ok": True, **STATUS})

    worker(monkeypatch, handler)
    response = await client.post(f"{BASE}/token", json={"token": TOKEN})
    assert response.json() == {"result": "ok"}
    assert TOKEN not in response.text
    assert seen == [{"path": "/v1/token", "body": {"token": TOKEN}}]
    assert client.marks == [1]  # type: ignore[attr-defined]


@pytest.mark.anyio
async def test_preview_returns_alba_wav(
    client: httpx.AsyncClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    pcm = (np.sin(np.arange(2400) / 10) * 0.2).astype("<f4").tobytes()

    def handler(request: httpx.Request) -> httpx.Response:
        assert json.loads(request.content)["voice_id"] == "alba"
        return httpx.Response(
            200,
            content=pcm,
            headers={"X-Audio-Format": "pcm_f32le", "X-Audio-Sample-Rate": "24000"},
        )

    worker(monkeypatch, handler)
    response = await client.post(f"{BASE}/preview")
    assert response.status_code == 200
    assert response.headers["content-type"] == "audio/wav"
    assert response.content[:4] == b"RIFF"


@pytest.mark.anyio
async def test_malformed_token_is_rejected_without_echo(
    client: httpx.AsyncClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    calls: list[int] = []

    def handler(_r: httpx.Request) -> httpx.Response:
        calls.append(1)
        return httpx.Response(200, json={"ok": True})

    worker(monkeypatch, handler)
    secret = "hf_" + "z" * 600
    for payload in ({"token": secret}, {"token": 4242}, {"token": ""}):
        response = await client.post(f"{BASE}/token", json=payload)
        assert response.status_code == 422
        assert response.json() == {"result": "invalid_token"}
        assert secret not in response.text and "4242" not in response.text
    response = await client.post(f"{BASE}/token", content=secret.encode())
    assert response.status_code == 422 and secret not in response.text
    assert calls == []


@pytest.mark.anyio
async def test_pocket_away_during_restart_reads_as_restarting(
    client: httpx.AsyncClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    def down(_r: httpx.Request) -> httpx.Response:
        raise httpx.ConnectError("restarting")

    worker(monkeypatch, down)
    monkeypatch.setattr(cloning_setup, "_restart_until", 0.0)
    assert (await client.get(BASE)).json()["pocket_installed"] is False
    monkeypatch.setattr(cloning_setup, "_restart_until", float("inf"))
    body = (await client.get(BASE)).json()
    assert body["pocket_installed"] is True and body["restarting"] is True
    worker(
        monkeypatch, lambda r: httpx.Response(200, json={**STATUS, "restarting": True})
    )
    body = (await client.get(BASE)).json()
    assert body["restarting"] and body["download"]["state"] == "restarting"


@pytest.mark.anyio
async def test_loading_worker_shows_download_progress_not_restart(
    client: httpx.AsyncClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    worker(
        monkeypatch,
        lambda r: httpx.Response(
            200,
            json={
                **STATUS,
                "loading": "cloning",
                "downloaded_bytes": 50,
                "total_bytes": 100,
            },
        ),
    )
    body = (await client.get(BASE)).json()
    assert body["restarting"] is False
    assert body["download"] == {
        "state": "downloading",
        "bytes": 50,
        "total": 100,
        "error": None,
    }


@pytest.mark.anyio
async def test_each_accepted_change_gets_a_fresh_watcher(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    import asyncio

    monkeypatch.setattr(cloning_setup, "_watch", None)
    started: list[int] = []

    async def follow() -> None:
        started.append(1)
        await asyncio.sleep(3600)

    monkeypatch.setattr(cloning_setup, "_follow_switch", follow)
    cloning_setup.follow_switch()
    first = cloning_setup._watch  # pyright: ignore[reportPrivateUsage]
    await asyncio.sleep(0)
    cloning_setup.follow_switch()
    second = cloning_setup._watch  # pyright: ignore[reportPrivateUsage]
    await asyncio.sleep(0)
    assert first is not second and first is not None and second is not None
    assert first.cancelled() or first.cancelling()
    assert started == [1, 1]
    second.cancel()
