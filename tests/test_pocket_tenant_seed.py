"""No network or DB required: preset tenant seeding and operator-override checks."""

import json
from typing import Any
from unittest.mock import AsyncMock

import httpx
import numpy as np
import pytest

from bawthub import handler as handler_module
from bawthub.openai_realtime_api_events import SessionConfig
from bawthub.tts.base_provider import TTSAudioChunk
from bawthub.tts.pocket_provider import PocketTTSProvider
from bawthub.tts.registry import TTSProviderRegistry
from bawthub.tts.seed_pocket_preset import NOT_APPLICABLE_EXIT, seed_preset
from bawthub.tts.settings.models import PocketSettings, VoiceUpsert
from bawthub.tts.settings.store import MemoryRepository, TtsSettingsStore
from tests.call_reply import start_reply

RECEIPT = {
    "voice_id": "alba",
    "source_sha256": "a" * 64,
    "state_sha256": "a" * 64,
    "model_revision": "pinned-public-checkpoint",
    "source_label": "Kyutai published preset embedding",
    "source_kind": "published_preset_embedding",
    "consent_attested": False,
    "available": True,
}
HEALTH = {
    "mode": "preset",
    "model_ready": True,
    "preset_available": True,
    "cloning_available": False,
    "model_revision": RECEIPT["model_revision"],
}


HOUSE = [
    {
        **RECEIPT,
        "voice_id": voice_id,
        "source_kind": "bundled_preset_state",
        "source_label": f"BawtHub house voice state {voice_id}",
    }
    for voice_id in ("bawthub-female", "bawthub-male")
]


def client(
    *,
    health: dict[str, Any] = HEALTH,
    receipt: dict[str, Any] = RECEIPT,
    house: list[dict[str, Any]] = HOUSE,
) -> httpx.Client:
    def respond(request: httpx.Request) -> httpx.Response:
        return httpx.Response(
            200,
            json=health
            if request.url.path == "/health"
            else {"voices": [receipt, *house]},
        )

    return httpx.Client(
        base_url="http://pocket-tts:8091", transport=httpx.MockTransport(respond)
    )


def test_new_tenant_seeds_once_and_preserves_operator_edits():
    store = TtsSettingsStore(MemoryRepository())
    with client() as worker:
        seed_preset(store, worker)
        assert store.get(PocketSettings).enabled
        voice = store.voice("pocket", "pocket:alba")
        assert (
            voice is not None and voice.config["source_kind"] == RECEIPT["source_kind"]
        )
        store.put_voice(
            "pocket",
            "pocket:alba",
            VoiceUpsert(name="My Alba", config=voice.config, enabled=False),
        )
        store.patch_settings("pocket", {"enabled": False})
        seed_preset(store, worker)
        assert not store.get(PocketSettings).enabled
        preserved = store.voice("pocket", "pocket:alba")
        assert preserved is not None
        assert preserved.name == "My Alba" and not preserved.enabled


def test_preset_install_catalogs_bawthub_voices_from_bundled_states():
    # TASK-3569: a CPU install without cloning still gets the shipping voices.
    store = TtsSettingsStore(MemoryRepository())
    with client() as worker:
        seed_preset(store, worker)
    female = store.voice("pocket", "pocket:bawthub-female")
    male = store.voice("pocket", "pocket:bawthub-male")
    assert female is not None and female.name == "BawtHub Female"
    assert male is not None and male.name == "BawtHub Male"
    assert female.config["source_kind"] == "bundled_preset_state"
    with client(house=HOUSE[1:]) as worker:
        with pytest.raises(RuntimeError, match="bawthub-female"):
            seed_preset(TtsSettingsStore(MemoryRepository()), worker)


def test_cloning_mode_is_not_applicable_and_changes_nothing():
    # TASK-2916: a cloning install must not wait for a preset that never comes.
    store = TtsSettingsStore(MemoryRepository())
    cloning = {
        "mode": "cloning",
        "model_ready": True,
        "preset_available": False,
        "cloning_available": True,
        "model_revision": RECEIPT["model_revision"],
    }
    with client(health=cloning) as worker:
        assert seed_preset(store, worker) is False
    assert NOT_APPLICABLE_EXIT not in (0, 1)
    assert store.voice("pocket", "pocket:alba") is None
    with client(health={**cloning, "model_ready": False}) as worker:
        with pytest.raises(RuntimeError):
            seed_preset(store, worker)


@pytest.mark.parametrize(
    "health,receipt",
    [
        ({**HEALTH, "preset_available": False}, RECEIPT),
        ({**HEALTH, "cloning_available": True}, RECEIPT),
        (HEALTH, {**RECEIPT, "consent_attested": True}),
        (HEALTH, {**RECEIPT, "source_kind": "cloned"}),
        (HEALTH, {**RECEIPT, "model_revision": "wrong"}),
    ],
)
def test_seed_refuses_unready_or_incompatible_worker(
    health: dict[str, Any], receipt: dict[str, Any]
) -> None:
    store = TtsSettingsStore(MemoryRepository())
    with client(health=health, receipt=receipt) as worker:
        with pytest.raises(RuntimeError):
            seed_preset(store, worker)
    assert not store.get(PocketSettings).enabled
    assert not store.voices("pocket")


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("selection", "preset_enabled", "speaks"),
    [
        (None, True, True),
        ("pocket:alba", True, True),
        ("pocket:missing", True, False),
        ("legacy-voice.wav", True, False),
        (None, False, False),
        ("pocket:alba", False, False),
    ],
)
async def test_realtime_call_uses_seeded_preset_only_when_unset_or_selected(
    monkeypatch: pytest.MonkeyPatch,
    selection: str | None,
    preset_enabled: bool,
    speaks: bool,
):
    from bawthub.tts import pocket_provider

    store = TtsSettingsStore(MemoryRepository())
    with client() as worker:
        seed_preset(store, worker)
    if not preset_enabled:
        preset = store.voice("pocket", "pocket:alba")
        assert preset is not None
        store.put_voice(
            "pocket", "pocket:alba", VoiceUpsert(config=preset.config, enabled=False)
        )
    monkeypatch.setattr(pocket_provider, "get_store", lambda: store)
    synthesis_requests = []

    def respond(request: httpx.Request) -> httpx.Response:
        if request.url.path == "/health":
            return httpx.Response(200, json=HEALTH)
        assert request.url.path == "/v1/synthesize"
        synthesis_requests.append(json.loads(request.content))
        return httpx.Response(
            200,
            headers={
                "x-audio-format": "pcm_f32le",
                "x-audio-sample-rate": "24000",
                "x-audio-channels": "1",
                "x-pocket-model-revision": str(RECEIPT["model_revision"]),
                "x-pocket-voice-state-sha256": str(RECEIPT["state_sha256"]),
            },
            content=np.full(1920, 0.1, dtype="<f4").tobytes(),
        )

    registry = TTSProviderRegistry(
        [PocketTTSProvider(transport=httpx.MockTransport(respond))],
        default_provider="pocket",
    )
    monkeypatch.setattr(handler_module, "get_registry", lambda: registry)
    handler = handler_module.BawtHubHandler()
    handler.recorder = None
    add = AsyncMock(side_effect=lambda quest: quest)
    monkeypatch.setattr(handler.quest_manager, "add", add)
    await handler.update_session(
        SessionConfig(voice=selection, allow_recording=False, tts_mode=True)
    )
    reply = start_reply(handler)
    reply.answer_ready.set()
    quest = await handler.start_up_tts(reply)
    if not speaks:
        assert quest is None
        add.assert_not_awaited()
        assert synthesis_requests == []
        return

    assert quest is not None
    session = await quest.init()
    try:
        await session.send("The call is speaking.")
        await session.send_eos()
        audio = [chunk async for chunk in session if isinstance(chunk, TTSAudioChunk)]
    finally:
        await session.__aexit__(None, None, None)
    assert synthesis_requests == [{"voice_id": "alba", "text": "The call is speaking."}]
    assert sum(len(chunk.pcm) for chunk in audio) == 1920
    assert any(sample > 0 for chunk in audio for sample in chunk.pcm)
