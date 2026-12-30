"""Registration receipts and retry recovery, without touching live voices."""

import hashlib
from collections.abc import AsyncIterator, Callable

import httpx
import pytest
from fastapi import FastAPI

from bawthub.tts import pocket_admin
from bawthub.tts.settings.admin_routes import router
from bawthub.tts.settings.models import TtsVoice, VoiceUpsert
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


def add_row(store: TtsSettingsStore, catalog_id: str, worker_id: str) -> None:
    config = {k: v for k, v in RECEIPT.items() if k != "available"}
    # Straight to the table: put_voice only takes pocket:<worker voice_id>.
    store._repo.upsert_voice(  # pyright: ignore[reportPrivateUsage]
        TtsVoice(
            provider="pocket",
            voice_id=catalog_id,
            name=catalog_id,
            config=config | {"voice_id": worker_id},
        )
    )


@pytest.mark.anyio
async def test_delete_removes_the_recording_with_its_last_voice(
    client: tuple[httpx.AsyncClient, TtsSettingsStore], monkeypatch: pytest.MonkeyPatch
) -> None:
    api, store = client
    calls: list[str] = []

    def handler(request: httpx.Request) -> httpx.Response:
        calls.append(f"{request.method} {request.url.path}")
        return httpx.Response(200, json={"deleted": True})

    worker(monkeypatch, handler)
    add_row(store, "pocket:melina", "melina")
    add_row(store, "pocket:copy", "melina")
    add_row(store, "alba", "alba")
    url = "/v1/tts/admin/voices/pocket/"
    assert (await api.delete(url + "pocket:melina")).status_code == 204
    assert calls == [], "another voice still speaks from it"
    assert (await api.delete(url + "pocket:copy")).status_code == 204
    assert calls == ["DELETE /v1/voices/melina"]
    assert (await api.delete(url + "alba")).status_code == 204
    assert (await api.delete(url + "pocket:copy")).status_code == 404
    assert len(calls) == 1
    assert not store.snapshot(fresh=True).voices_for("pocket")


def unreachable(request: httpx.Request) -> httpx.Response:
    raise httpx.ConnectError("down", request=request)


@pytest.mark.anyio
@pytest.mark.parametrize(
    "handler",
    [
        unreachable,
        lambda _: httpx.Response(500),
        lambda _: httpx.Response(404),  # a worker too old to delete
        lambda _: httpx.Response(200, json={}),
    ],
)
async def test_failed_recording_delete_keeps_the_voice(
    client: tuple[httpx.AsyncClient, TtsSettingsStore],
    monkeypatch: pytest.MonkeyPatch,
    handler: Callable[[httpx.Request], httpx.Response],
) -> None:
    api, store = client
    worker(monkeypatch, handler)
    add_row(store, "pocket:melina", "melina")
    response = await api.delete("/v1/tts/admin/voices/pocket/pocket:melina")
    assert response.status_code == 503
    assert "the voice was kept" in response.json()["detail"]
    assert len(store.snapshot(fresh=True).voices_for("pocket")) == 1


@pytest.mark.anyio
async def test_a_refreshed_receipt_keeps_the_gender_the_voice_was_given(
    client: tuple[httpx.AsyncClient, TtsSettingsStore], monkeypatch: pytest.MonkeyPatch
) -> None:
    """TASK-4742: the worker doesn't know it."""
    _, store = client
    config = {k: v for k, v in RECEIPT.items() if k != "available"}
    store.put_voice(
        "pocket",
        "pocket:melina",
        VoiceUpsert(name="Melina", enabled=True, config=config | {"gender": "female"}),
    )
    worker(
        monkeypatch,
        lambda _: httpx.Response(
            200, json={"voices": [RECEIPT | {"model_revision": "newer"}]}
        ),
    )
    async with pocket_admin.pocket_client() as api:
        assert (await pocket_admin.refresh_receipts(api))["updated"]
    voice = store.voice("pocket", "pocket:melina")
    assert voice is not None
    assert (voice.config["model_revision"], voice.config["gender"]) == (
        "newer",
        "female",
    )
