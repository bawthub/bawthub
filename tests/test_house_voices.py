import asyncio
from types import SimpleNamespace
from typing import Any

import pytest

from bawthub.tts import cloning_setup, house_voices, pocket_admin
from bawthub.tts.settings import store as store_mod


def _run(
    monkeypatch: pytest.MonkeyPatch,
    status: dict[str, Any],
    present: list[str],
    bundled: tuple[str, ...] = (),
) -> tuple[list[str], list[str], list[int]]:
    calls: list[str] = []
    marks: list[int] = []

    async def fake_status() -> dict[str, Any]:
        return status

    async def fake_register(
        voice_id: str, name: str, label: str, data: bytes
    ) -> dict[str, Any]:
        assert data[:4] == b"RIFF"
        calls.append(voice_id)
        return {}

    async def fake_mark() -> None:
        marks.append(1)

    monkeypatch.setattr(cloning_setup, "pocket_status", fake_status)
    monkeypatch.setattr(cloning_setup, "mark_changed", fake_mark)
    monkeypatch.setattr(pocket_admin, "register_reference", fake_register)

    async def fake_default() -> bool:
        marks.append(2)
        return True

    monkeypatch.setattr(house_voices, "ensure_default_voice", fake_default)
    rows = [
        SimpleNamespace(
            voice_id=v,
            config={"source_kind": "bundled_preset_state"} if v in bundled else {},
        )
        for v in present
    ]
    monkeypatch.setattr(
        store_mod, "get_store", lambda: SimpleNamespace(voices=lambda p: rows)
    )
    added = asyncio.run(house_voices.ensure_registered())
    return added, calls, marks


def test_bundled_references_exist() -> None:
    for voice in house_voices.HOUSE_VOICES:
        assert voice.reference()[:4] == b"RIFF"


def test_registers_missing_voices_when_cloning_is_ready(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    added, calls, marks = _run(
        monkeypatch, {"cloning_available": True}, ["pocket:bawthub-male"]
    )
    assert calls == ["bawthub-female"]
    assert added == ["pocket:bawthub-female"]
    assert marks == [1, 2]  # state marked, then the fallback default set


def test_does_nothing_without_cloning(monkeypatch: pytest.MonkeyPatch) -> None:
    added, calls, marks = _run(monkeypatch, {"cloning_available": False}, [])
    assert (added, calls, marks) == ([], [], [])


def test_does_nothing_when_all_present(monkeypatch: pytest.MonkeyPatch) -> None:
    added, calls, marks = _run(
        monkeypatch,
        {"cloning_available": True},
        ["pocket:bawthub-male", "pocket:bawthub-female"],
    )
    assert (added, calls, marks) == ([], [], [2])


def test_cloning_replaces_bundled_preset_rows(monkeypatch: pytest.MonkeyPatch) -> None:
    # TASK-3569: a preset install switched to cloning has catalog rows the
    # cloning worker does not serve; they are cloned from their references.
    both = ["pocket:bawthub-male", "pocket:bawthub-female"]
    added, calls, marks = _run(
        monkeypatch, {"cloning_available": True}, both, bundled=tuple(both)
    )
    assert sorted(calls) == ["bawthub-female", "bawthub-male"]
    assert sorted(added) == sorted(both)
    assert marks == [1, 2]


class _MixStore:
    def __init__(self, existing: set[str]) -> None:
        self.rows: dict[str, Any] = {v: object() for v in existing}

    def voice(self, provider: str, voice_id: str) -> Any:
        assert provider == "moshi"
        return self.rows.get(voice_id)

    def put_voice(self, provider: str, voice_id: str, body: Any) -> None:
        self.rows[voice_id] = body


def test_seeds_missing_moshi_mixes_only() -> None:
    store = _MixStore({"bawthub-male"})
    assert house_voices.ensure_moshi_mixes(store) == ["bawthub-female"]
    body = store.rows["bawthub-female"]
    assert body.name == "BawtHub Female"
    assert body.config["path_on_server"] == "bawthub-mix/bawthub-female.wav"
    assert len(body.config["mix"]) == 3
    assert house_voices.ensure_moshi_mixes(store) == []


def test_mix_rows_validate_as_moshi_config() -> None:
    from bawthub.tts.settings.models import MoshiVoiceConfig

    for voice_id, spec in house_voices.MOSHI_MIXES.items():
        MoshiVoiceConfig.model_validate(
            {
                "path_on_server": f"bawthub-mix/{voice_id}.wav",
                "local": True,
                "mix": spec["mix"],
            }
        )


class _Res:
    def __init__(self, body: dict[str, Any]) -> None:
        self.body = body

    def raise_for_status(self) -> None:
        pass

    def json(self) -> dict[str, Any]:
        return self.body


def _default_run(monkeypatch: pytest.MonkeyPatch, current: Any) -> list[Any]:
    import httpx

    puts: list[Any] = []

    class FakeClient:
        def __init__(self, **_: Any) -> None:
            pass

        async def __aenter__(self) -> "FakeClient":
            return self

        async def __aexit__(self, *_: Any) -> None:
            pass

        async def get(self, url: str, params: Any) -> _Res:
            rows = (
                [] if current is None else [{"key": "default_voice", "value": current}]
            )
            return _Res({"settings": rows})

        async def put(self, url: str, json: Any) -> _Res:
            puts.append(json)
            return _Res({})

    monkeypatch.setattr(httpx, "AsyncClient", FakeClient)
    asyncio.run(house_voices.ensure_default_voice())
    return puts


def test_fallback_default_set_when_unset(monkeypatch: pytest.MonkeyPatch) -> None:
    puts = _default_run(monkeypatch, None)
    assert puts == [
        {
            "scope_type": "global",
            "key": "default_voice",
            "value": "pocket:bawthub-female",
        }
    ]


def test_fallback_default_keeps_owner_pick(monkeypatch: pytest.MonkeyPatch) -> None:
    assert _default_run(monkeypatch, "pocket:bawthub-male") == []
