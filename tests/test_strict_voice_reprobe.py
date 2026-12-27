"""TASK-3479: a momentarily unreachable owner must not refuse a valid voice."""

import pytest

from bawthub.tts import registry as registry_mod
from bawthub.tts import utterance
from bawthub.tts.base_provider import ProviderStatus


class _Owner:
    provider_name = "fakeowner"
    exact_voice_required = False
    available_voices: list = []
    connection_needed: str | None = None
    configured = True
    paused = False

    def __init__(self, results: list[bool]):
        self._results = list(results)
        self.probes = 0
        self.catalog_reads = 0
        self.is_available = False

    def owns_voice(self, voice_id: str) -> bool:
        return voice_id == "blend-x"

    def describe_status(self) -> ProviderStatus:
        return ProviderStatus(
            name=self.provider_name,
            configured=self.configured,
            healthy=self.is_available,
            voice_count=1,
            extras={"paused": self.paused},
        )

    async def probe_availability(self) -> bool:
        self.probes += 1
        self.is_available = self._results.pop(0) if self._results else False
        return self.is_available

    async def refresh_catalog(self) -> None:
        self.catalog_reads += 1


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


def test_unavailable_reason_says_what_the_voice_needs(
    monkeypatch: pytest.MonkeyPatch,
):
    owner = _Owner([])
    reg = _registry(owner, monkeypatch)
    assert reg.unavailable_reason("blend-x") == "Fakeowner isn't reachable right now"
    owner.paused = True
    assert (
        reg.unavailable_reason("blend-x")
        == "Your Fakeowner plan is out of calls right now"
    )
    owner.configured = False
    assert reg.unavailable_reason("blend-x") == "This voice needs Fakeowner connected"
    owner.connection_needed = "a Moshi voice server"
    assert reg.unavailable_reason("blend-x") == "This voice needs a Moshi voice server"
    assert reg.unavailable_reason("nope") == "This voice isn't available here"


class _Other(_Owner):
    provider_name = "other"

    def owns_voice(self, voice_id: str) -> bool:
        return False


@pytest.mark.asyncio
async def test_a_chosen_voice_never_moves_to_another_engine(
    monkeypatch: pytest.MonkeyPatch,
):
    owner, other = _Owner([False]), _Other([True, True])
    reg = _registry(owner, monkeypatch)
    reg._providers[other.provider_name] = other  # type: ignore[assignment]
    assert await reg.select_template("blend-x") is None
    # With no voice chosen, any engine that works will do.
    assert await reg.select_template(None) is other


@pytest.mark.asyncio
async def test_an_engine_connected_later_loads_its_voices(
    monkeypatch: pytest.MonkeyPatch,
):
    owner = _Owner([False, True, True])
    reg = _registry(owner, monkeypatch)
    monkeypatch.setattr(registry_mod, "HEALTH_TTL_SEC", 0.0)
    assert await reg.select_template("blend-x") is None
    assert owner.catalog_reads == 0
    assert await reg.select_template("blend-x") is owner
    assert await reg.select_template("blend-x") is owner
    assert owner.catalog_reads == 1
