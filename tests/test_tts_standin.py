"""Pocket stand-ins while Moshi TTS sleeps (TASK-1678 slice 3).

No network and no live voices: the store is in memory, HF and the Pocket
worker are httpx mock transports, and TtsPower is driven by a fake route.
"""

# pyright: reportPrivateUsage=false

from __future__ import annotations

import asyncio
import hashlib
import io
import re
import wave
from collections.abc import AsyncIterator, Iterator
from typing import Any, cast

import httpx
import pytest
from fastapi import FastAPI

from bawthub.tts import idle_sleep, moshi_voice_pins, pocket_admin, standin
from bawthub.tts.base_provider import BaseTTSProvider
from bawthub.tts.moshi_voice_pins import VoicePins
from bawthub.tts.settings.admin_routes import router
from bawthub.tts.settings.models import MoshiSettings, VoiceUpsert
from bawthub.tts.settings.store import MemoryRepository, TtsSettingsStore, set_store
from tests.test_tts_idle_sleep import Clock, FakeRoute, _answer, _power


@pytest.fixture(autouse=True)
def unpinned_voices(monkeypatch: pytest.MonkeyPatch) -> None:
    """Most tests exercise the unpinned (latest-revision) path."""
    monkeypatch.setattr(moshi_voice_pins, "voice_pins", lambda: None)


POCKET_ID = re.compile(r"^[a-z][a-z0-9_-]{0,63}$")


def _wav(seconds: float = 0.2) -> bytes:
    buf = io.BytesIO()
    with wave.open(buf, "wb") as w:
        w.setnchannels(1)
        w.setsampwidth(2)
        w.setframerate(24000)
        w.writeframes(b"\x10\x00" * int(24000 * seconds))
    return buf.getvalue()


@pytest.fixture
def anyio_backend() -> str:
    return "asyncio"


@pytest.fixture
def store() -> Iterator[TtsSettingsStore]:
    value = TtsSettingsStore(MemoryRepository())
    set_store(value)
    value.put_voice(
        "moshi",
        "vctk-p303",
        VoiceUpsert(name="Nova", config={"path_on_server": "vctk/p303_023.wav"}),
    )
    yield value
    set_store(None)


# ── IDs ────────────────────────────────────────────────────────────────────


@pytest.mark.parametrize(
    "path",
    [
        "vctk/p303_023.wav",
        "expresso/ex04-ex02_awe_001_channel2_1013s.wav",
        "unmute-prod-website/" + "x" * 200 + ".wav",
        "Weird Folder/Ünïcode name.wav",
        "1234.wav",
    ],
)
def test_standin_ids_are_valid_pocket_ids_and_distinct(path: str):
    vid = standin.standin_voice_id(path)
    assert POCKET_ID.fullmatch(vid), vid
    assert standin.standin_voice_id(path) == vid  # deterministic
    assert standin.standin_voice_id(path + "x") != vid
    assert standin.standin_catalog_id(path) == f"pocket:{vid}"


def test_saved_mix_standin_is_the_pocket_voice_named_after_the_mix():
    assert standin.standin_voice_id("bawthub-mix/sample-voice.wav") == "sample-voice"
    assert (
        standin.standin_catalog_id("bawthub-mix/sample-voice.wav")
        == "pocket:sample-voice"
    )
    # A mix key that isn't a valid Pocket ID falls back to the hashed form.
    assert standin.standin_voice_id("bawthub-mix/Bad Name.wav").startswith("moshi-")


def test_reference_url_comes_from_the_moshi_voice_folder():
    folder = MoshiSettings().voice_folder
    assert (
        standin.reference_url(folder, "vctk/p303_023.wav")
        == "https://huggingface.co/kyutai/tts-voices/resolve/main/vctk/p303_023.wav"
    )
    assert standin.reference_url("/local/voices", "vctk/p303_023.wav") is None
    assert standin.reference_url(folder, "vctk/p303_023.safetensors") is None
    assert standin.reference_url(folder, "../secrets.wav") is None


# ── request_wake ───────────────────────────────────────────────────────────


def test_request_wake_starts_a_wake_without_waiting_and_fails_fast():
    async def run():
        clock = Clock()
        route = FakeRoute({"wake": [_answer("refused")]})
        power = _power(route, clock)
        assert power.request_wake() is False  # awake: nothing to do
        power.state = "asleep"
        assert power.request_wake() is True
        assert power.request_wake() is True  # same wake, not a second one
        assert power._wake_task is not None
        await power._wake_task
        assert route.posts("wake") == 1 and power.state == "asleep"
        # The failed background wake isn't retried on every reply.
        assert power.request_wake() is False
        clock.now += idle_sleep.WAKE_RETRY_SEC + 1
        assert power.request_wake() is True
        assert power._wake_task is not None
        await power._wake_task
        assert route.posts("wake") == 2

    asyncio.run(run())


# ── reply_voice ────────────────────────────────────────────────────────────


class _Template:
    def __init__(self, name: str):
        self.provider_name = name


def _template(name: str) -> BaseTTSProvider:
    """A provider-shaped stand-in: reply_voice only reads provider_name."""
    return cast(BaseTTSProvider, _Template(name))


class _Registry:
    def __init__(self, pocket: BaseTTSProvider | None):
        self.pocket = pocket
        self.asked: list[str] = []

    async def select_template(
        self, voice_id: str, *, strict: bool = False
    ) -> BaseTTSProvider | None:
        self.asked.append(voice_id)
        return self.pocket


class _Power:
    def __init__(self, state: str):
        self.state = state
        self.wakes = 0

    def request_wake(self) -> bool:
        self.wakes += 1
        return True


def _wire(
    monkeypatch: pytest.MonkeyPatch, state: str, pocket: BaseTTSProvider | None
) -> tuple[_Power, _Registry]:
    power, registry = _Power(state), _Registry(pocket)
    monkeypatch.setattr(idle_sleep, "get_tts_power", lambda: power)
    import bawthub.tts.registry as registry_mod

    monkeypatch.setattr(registry_mod, "get_registry", lambda: registry)
    return power, registry


def _register_standin(store: TtsSettingsStore, path: str, enabled: bool = True):
    store.put_voice(
        "pocket",
        standin.standin_catalog_id(path),
        VoiceUpsert(
            name="Nova (Pocket stand-in)",
            config={
                "voice_id": standin.standin_voice_id(path),
                "source_sha256": "a" * 64,
                "state_sha256": "b" * 64,
                "model_revision": "test-revision",
                "source_label": f"Moshi stand-in: kyutai/tts-voices/{path}",
            },
            enabled=enabled,
        ),
    )


@pytest.mark.anyio
async def test_awake_moshi_and_other_providers_are_untouched(
    store: TtsSettingsStore, monkeypatch: pytest.MonkeyPatch
):
    moshi, pocket = _template("moshi"), _template("pocket")
    _register_standin(store, "vctk/p303_023.wav")
    power, _ = _wire(monkeypatch, "awake", pocket)
    assert await standin.reply_voice(moshi, "vctk/p303_023.wav") == (
        moshi,
        "vctk/p303_023.wav",
    )
    azure = _template("azure")
    power.state = "asleep"
    assert await standin.reply_voice(azure, "x") == (azure, "x")
    assert power.wakes == 0


@pytest.mark.parametrize("state", ["asleep", "sleeping", "waking"])
@pytest.mark.anyio
async def test_sleeping_moshi_with_a_standin_speaks_pocket_and_wakes(
    store: TtsSettingsStore, monkeypatch: pytest.MonkeyPatch, state: str
):
    moshi, pocket = _template("moshi"), _template("pocket")
    path = "vctk/p303_023.wav"
    _register_standin(store, path)
    power, registry = _wire(monkeypatch, state, pocket)
    chosen, voice = await standin.reply_voice(moshi, path)
    assert chosen is pocket and voice == standin.standin_catalog_id(path)
    assert power.wakes == 1 and registry.asked == [voice]


@pytest.mark.anyio
async def test_no_standin_disabled_or_unhealthy_pocket_waits_for_moshi(
    store: TtsSettingsStore, monkeypatch: pytest.MonkeyPatch
):
    moshi = _template("moshi")
    path = "vctk/p303_023.wav"
    power, _ = _wire(monkeypatch, "asleep", _template("pocket"))
    assert await standin.reply_voice(moshi, path) == (moshi, path)  # none
    _register_standin(store, path, enabled=False)
    assert await standin.reply_voice(moshi, path) == (moshi, path)  # disabled
    _register_standin(store, path)
    power, _ = _wire(monkeypatch, "asleep", None)  # Pocket unhealthy
    assert await standin.reply_voice(moshi, path) == (moshi, path)
    assert power.wakes == 1  # Moshi still woken


# ── Registration ───────────────────────────────────────────────────────────


@pytest.fixture
async def api(store: TtsSettingsStore) -> AsyncIterator[httpx.AsyncClient]:
    app = FastAPI()
    app.include_router(router)
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app), base_url="http://test"
    ) as value:
        yield value


_REAL_FETCH = standin.fetch_reference


def _hf(monkeypatch: pytest.MonkeyPatch, body: bytes, status: int = 200) -> list[str]:
    seen: list[str] = []

    def handler(request: httpx.Request) -> httpx.Response:
        seen.append(str(request.url))
        return httpx.Response(status, content=body)

    async def fetch(url: str, client: httpx.AsyncClient | None = None) -> bytes:
        async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as c:
            return await _REAL_FETCH(url, c)

    monkeypatch.setattr(standin, "fetch_reference", fetch)
    return seen


def _worker(monkeypatch: pytest.MonkeyPatch) -> list[dict[str, Any]]:
    posts: list[dict[str, Any]] = []

    def handler(request: httpx.Request) -> httpx.Response:
        body = request.read()
        voice_match = re.search(rb'name="voice_id"\r\n\r\n([^\r]+)', body)
        label_match = re.search(rb'name="source_label"\r\n\r\n([^\r]+)', body)
        assert voice_match and label_match
        voice_id, label = voice_match.group(1), label_match.group(1)
        reference = body.split(b"\r\n\r\n", 4)[-1].rsplit(b"\r\n--", 1)[0]
        posts.append({"voice_id": voice_id.decode(), "label": label.decode()})
        return httpx.Response(
            201,
            json={
                "voice_id": voice_id.decode(),
                "source_label": label.decode(),
                "available": True,
                "source_sha256": hashlib.sha256(reference).hexdigest(),
                "state_sha256": "b" * 64,
                "model_revision": "test-revision",
            },
        )

    monkeypatch.setattr(
        pocket_admin,
        "pocket_client",
        lambda: httpx.AsyncClient(
            transport=httpx.MockTransport(handler), base_url="http://worker"
        ),
    )
    return posts


@pytest.mark.anyio
async def test_standin_registration_clones_moshis_own_reference(
    api: httpx.AsyncClient, store: TtsSettingsStore, monkeypatch: pytest.MonkeyPatch
):
    seen = _hf(monkeypatch, _wav())
    posts = _worker(monkeypatch)
    response = await api.post(
        "/v1/tts/admin/pocket/standins",
        json={"moshi_voice_ids": ["vctk-p303", "missing-voice"]},
    )
    assert response.status_code == 200
    ok, missing = response.json()["results"]
    path = "vctk/p303_023.wav"
    assert ok["ok"] is True and ok["id"] == standin.standin_catalog_id(path)
    assert ok["name"] == "Nova (Pocket stand-in)"
    assert seen == [
        "https://huggingface.co/kyutai/tts-voices/resolve/main/vctk/p303_023.wav"
    ]
    assert posts[0]["label"] == f"Moshi stand-in: kyutai/tts-voices/{path}"
    assert missing["ok"] is False and "not a catalog Moshi voice" in missing["error"]
    assert standin.registered_standin(path) == ok["id"]


@pytest.mark.anyio
async def test_standin_registration_rejects_non_wav_and_oversize(
    api: httpx.AsyncClient, store: TtsSettingsStore, monkeypatch: pytest.MonkeyPatch
):
    _worker(monkeypatch)
    _hf(monkeypatch, b"<html>not found</html>")
    (result,) = (
        await api.post(
            "/v1/tts/admin/pocket/standins", json={"moshi_voice_ids": ["vctk-p303"]}
        )
    ).json()["results"]
    assert result["ok"] is False and "not a WAV" in result["error"]
    monkeypatch.setattr(standin, "MAX_REFERENCE_BYTES", 1000)
    _hf(monkeypatch, _wav(1.0))
    (result,) = (
        await api.post(
            "/v1/tts/admin/pocket/standins", json={"moshi_voice_ids": ["vctk-p303"]}
        )
    ).json()["results"]
    assert result["ok"] is False and "10 MiB" in result["error"]
    assert standin.registered_standin("vctk/p303_023.wav") is None


def _pin(monkeypatch: pytest.MonkeyPatch, files: dict[str, tuple[str, int]]) -> None:
    pins = VoicePins("kyutai/tts-voices", "c" * 40, files)
    monkeypatch.setattr(moshi_voice_pins, "voice_pins", lambda: pins)


def test_pinned_reference_url_uses_the_pinned_revision(monkeypatch: pytest.MonkeyPatch):
    folder = "hf-snapshot://kyutai/tts-voices/**/*.safetensors"
    _pin(monkeypatch, {"vctk/p303_023.wav": ("a" * 64, 1)})
    assert standin.reference_url(folder, "vctk/p303_023.wav") == (
        f"https://huggingface.co/kyutai/tts-voices/resolve/{'c' * 40}/vctk/p303_023.wav"
    )
    assert standin.reference_url(folder, "vctk/unpinned.wav") is None


@pytest.mark.anyio
async def test_pinned_reference_must_match_its_sha256(
    api: httpx.AsyncClient, store: TtsSettingsStore, monkeypatch: pytest.MonkeyPatch
):
    body = _wav()
    _worker(monkeypatch)
    _hf(monkeypatch, body)
    _pin(monkeypatch, {"vctk/p303_023.wav": ("0" * 64, len(body))})
    (bad,) = (
        await api.post(
            "/v1/tts/admin/pocket/standins", json={"moshi_voice_ids": ["vctk-p303"]}
        )
    ).json()["results"]
    assert bad["ok"] is False and "pinned SHA-256" in bad["error"]
    _pin(
        monkeypatch,
        {"vctk/p303_023.wav": (hashlib.sha256(body).hexdigest(), len(body))},
    )
    (good,) = (
        await api.post(
            "/v1/tts/admin/pocket/standins", json={"moshi_voice_ids": ["vctk-p303"]}
        )
    ).json()["results"]
    assert good["ok"] is True
