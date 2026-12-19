"""TASK-3479: a momentarily unreachable owner must not refuse a valid voice."""

import pytest

from bawthub.tts import registry as registry_mod
from bawthub.tts import utterance


class _Owner:
    provider_name = "fakeowner"
    exact_voice_required = False
    available_voices: list = []

    def __init__(self, results: list[bool]):
        self._results = list(results)
        self.probes = 0
        self.is_available = False

    def owns_voice(self, voice_id: str) -> bool:
        return voice_id == "blend-x"

    async def probe_availability(self) -> bool:
        self.probes += 1
        self.is_available = self._results.pop(0) if self._results else False
        return self.is_available


def _registry(
    owner: _Owner, monkeypatch: pytest.MonkeyPatch
) -> registry_mod.TTSProviderRegistry:
    monkeypatch.setattr(registry_mod, "STRICT_REPROBE_DELAY_SEC", 0.0)
    reg = registry_mod.TTSProviderRegistry()
    reg._providers[owner.provider_name] = owner  # type: ignore[assignment]
    return reg


@pytest.mark.asyncio
async def test_strict_reprobes_unreachable_owner(monkeypatch: pytest.MonkeyPatch):
    owner = _Owner([False, True])
    reg = _registry(owner, monkeypatch)
    assert await reg.select_template("blend-x", strict=True) is owner
    assert owner.probes == 2


@pytest.mark.asyncio
async def test_strict_down_owner_is_retryable(monkeypatch: pytest.MonkeyPatch):
    owner = _Owner([False, False, False])
    reg = _registry(owner, monkeypatch)
    monkeypatch.setattr(reg, "get_template", lambda _name: None)
    with pytest.raises(utterance.VoiceUnavailableError) as exc:
        await utterance.select_voice_template("blend-x", registry=reg)
    assert exc.value.retryable is True
    assert owner.probes == 1 + registry_mod.STRICT_REPROBE_ATTEMPTS


@pytest.mark.asyncio
async def test_strict_unknown_voice_not_retryable(monkeypatch: pytest.MonkeyPatch):
    reg = _registry(_Owner([]), monkeypatch)
    monkeypatch.setattr(reg, "get_template", lambda _name: None)
    with pytest.raises(utterance.VoiceUnavailableError) as exc:
        await utterance.select_voice_template("nope", registry=reg)
    assert exc.value.retryable is False
