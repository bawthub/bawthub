"""Registration receipts and retry recovery, without touching live voices."""

import hashlib
from collections.abc import AsyncIterator, Callable

import httpx
import pytest
from fastapi import FastAPI

from bawthub.tts import pocket_admin
from bawthub.tts.settings.admin_routes import router
from bawthub.tts.settings.store import MemoryRepository, TtsSettingsStore, set_store

REFERENCE = b"RIFFfake-reference-WAVE"
RECEIPT = {
    "voice_id": "melina",
    "source_label": "approved recording",
    "available": True,
    "source_sha256": hashlib.sha256(REFERENCE).hexdigest(),
    "state_sha256": "b" * 64,
    "model_revision": "test-revision",
}


@pytest.fixture
def anyio_backend() -> str:
    return "asyncio"


@pytest.fixture
async def client() -> AsyncIterator[tuple[httpx.AsyncClient, TtsSettingsStore]]:
    store = TtsSettingsStore(MemoryRepository())
    set_store(store)
    app = FastAPI()
    app.include_router(router)
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app), base_url="http://test"
    ) as value:
        yield value, store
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


async def register(client: httpx.AsyncClient, **fields: str) -> httpx.Response:
    return await client.post(
        "/v1/tts/admin/pocket/voices",
        data={
            "voice_id": "melina",
            "name": "Melina",
            "source_label": "approved recording",
            "consent_attested": "true",
            **fields,
        },
        files={"reference": ("source.wav", REFERENCE, "audio/wav")},
    )


@pytest.mark.anyio
async def test_registration_persists_exact_receipt(
    client: tuple[httpx.AsyncClient, TtsSettingsStore], monkeypatch: pytest.MonkeyPatch
) -> None:
    api, store = client
    worker(monkeypatch, lambda _: httpx.Response(201, json=RECEIPT))
    response = await register(api)
    assert response.status_code == 200
    assert response.json()["id"] == "pocket:melina"
    voice = store.voice("pocket", "pocket:melina")
    assert voice is not None
    assert voice.config["source_sha256"] == RECEIPT["source_sha256"]


@pytest.mark.anyio
@pytest.mark.parametrize(
    "receipt,status",
    [
        (RECEIPT, 200),
        (RECEIPT | {"available": False}, 409),
        (RECEIPT | {"source_sha256": "c" * 64}, 409),
        (RECEIPT | {"state_sha256": None}, 503),
    ],
)
async def test_duplicate_registration_only_recovers_valid_identical_state(
    client: tuple[httpx.AsyncClient, TtsSettingsStore],
    monkeypatch: pytest.MonkeyPatch,
    receipt: dict[str, str | bool | None],
    status: int,
) -> None:
    api, store = client
    worker(
        monkeypatch,
        lambda request: (
            httpx.Response(409)
            if request.method == "POST"
            else httpx.Response(200, json={"voices": [receipt]})
        ),
    )
    response = await register(api)
    assert response.status_code == status
    assert bool(store.voices("pocket")) == (status == 200)


@pytest.mark.anyio
@pytest.mark.parametrize(
    "fields",
    [
        {"consent_attested": "false"},
        {"voice_id": "Melina"},
        {"voice_id": "1melina"},
        {"voice_id": "../escape"},
    ],
)
async def test_invalid_registration_never_contacts_worker(
    client: tuple[httpx.AsyncClient, TtsSettingsStore],
    monkeypatch: pytest.MonkeyPatch,
    fields: dict[str, str],
) -> None:
    api, store = client

    def forbidden(_: httpx.Request) -> httpx.Response:
        pytest.fail("invalid registration reached worker")

    worker(monkeypatch, forbidden)
    assert (await register(api, **fields)).status_code == 400
    assert not store.voices("pocket")


@pytest.mark.anyio
async def test_worker_receipt_cannot_substitute_reference(
    client: tuple[httpx.AsyncClient, TtsSettingsStore], monkeypatch: pytest.MonkeyPatch
) -> None:
    api, store = client
    worker(
        monkeypatch,
        lambda _: httpx.Response(201, json=RECEIPT | {"source_sha256": "c" * 64}),
    )
    assert (await register(api)).status_code == 502
    assert not store.voices("pocket")
