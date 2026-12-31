"""TASK-4523: a bot's own speech speed reaches its voice, on calls and in chat."""

from __future__ import annotations

import asyncio
from types import SimpleNamespace
from typing import Any

import pydantic
import pytest
from starlette.datastructures import QueryParams

import bawthub.handler as handler_mod
import bawthub.openai_realtime_api_events as ora
from bawthub.handler import BawtHubHandler
from bawthub.tts.azure_provider import AzureTTSProvider, speech_rate_attr
from bawthub.tts.moshi_provider import MoshiTTSProvider
from bawthub.tts.settings import AzureSettings
from bawthub.tts.settings.store import MemoryRepository, TtsSettingsStore, set_store
from bawthub.tts.voice_speed import asked_speech_rate
from tests.call_reply import start_reply


def test_rate_attr_is_relative_percent() -> None:
    assert speech_rate_attr(None) is None
    assert speech_rate_attr(1.0) is None
    assert speech_rate_attr(1.15) == "+15%"
    assert speech_rate_attr(0.8) == "-20%"


def test_session_bounds_the_speed() -> None:
    assert ora.SessionConfig(bot_speed=1.3).bot_speed == 1.3
    with pytest.raises(pydantic.ValidationError):
        ora.SessionConfig(bot_speed=5)


@pytest.mark.parametrize(
    ("query", "rate"),
    [("bot_speed=1.2", 1.2), ("", None), ("bot_speed=fast", None)]
    + [(f"bot_speed={bad}", None) for bad in ("9", "nan")],
)
def test_chat_voice_url_names_the_speed(query: str, rate: float | None) -> None:
    socket = SimpleNamespace(query_params=QueryParams(query))
    assert asked_speech_rate(socket) == rate
    assert asked_speech_rate(SimpleNamespace()) is None


def test_a_bots_speed_beats_the_moshi_voices_own() -> None:
    template = MoshiTTSProvider()
    spoken = [
        vars(template.new_session(voice="a.wav", speech_rate=rate))["_speed"]
        for rate in (1.2, None)
    ]
    assert spoken == [1.2, None], "None reads the voice's saved speed"


def test_azure_session_carries_the_rate() -> None:
    template = AzureTTSProvider(speech_key="k", speech_region="r")
    session = template.new_session(voice="en-US-SampleNeural", speech_rate=1.15)
    assert vars(session)["_speech_rate"] == 1.15


@pytest.mark.parametrize(
    ("bot", "stored", "asked", "kept"),
    [
        (None, None, "+10%", "+10%"),  # Nothing set: the site's.
        (None, "slow", None, "slow"),  # Azure's own default rate stays.
        (1.2, "slow", "+20%", "+20%"),
        (1.0, "slow", None, None),  # Normal on purpose, not "unset".
        (1.0, None, None, None),
    ],
)
def test_azure_falls_back_to_the_sites_speed(
    bot: float | None, stored: str | None, asked: str | None, kept: str | None
) -> None:
    store = TtsSettingsStore(MemoryRepository())
    store.patch_settings("playback", {"speech_speed": 1.1})
    set_store(store)
    try:
        provider = AzureTTSProvider(speech_key="k", speech_region="r", speech_rate=bot)
        provider._provider_settings = AzureSettings(default_rate=stored)  # pyright: ignore[reportPrivateUsage]
        assert provider._resolve_rate() == asked  # pyright: ignore[reportPrivateUsage]
        assert vars(provider)["_provider_settings"].default_rate == kept
    finally:
        set_store(None)


class _Session:
    async def __aenter__(self) -> "_Session":
        return self

    async def __aexit__(self, *_: Any) -> None:
        return None


class _Template:
    provider_name = "sample"

    def __init__(self) -> None:
        self.calls: list[dict[str, Any]] = []

    def resolve_voice(self, voice_id: str) -> str:
        return voice_id

    async def voice_problem(self, _engine_voice: str) -> str | None:
        return None

    def new_session(self, **kwargs: Any) -> _Session:
        self.calls.append(kwargs)
        return _Session()


class _Registry:
    def __init__(self, template: _Template) -> None:
        self.template = template

    def realtime_voice_id(self, voice: str | None) -> str | None:
        return voice

    async def select_template(
        self, _voice: str | None, *, strict: bool = False
    ) -> _Template:
        return self.template


@pytest.mark.asyncio
async def test_a_call_speaks_at_its_bots_speed(monkeypatch: pytest.MonkeyPatch) -> None:
    template = _Template()
    monkeypatch.setattr(handler_mod, "get_registry", lambda: _Registry(template))
    handler = BawtHubHandler()
    handler.tts_voice = "sample-voice"

    async def idle_loop(*_: Any) -> None:
        await asyncio.sleep(0)

    handler._tts_loop = idle_loop  # type: ignore[method-assign]
    updates: list[dict[str, Any]] = [
        {"bot_speed": 1.3},
        {"voice_filter": True},  # Says nothing about speed: it stays.
        {"speech_rate": 1.0},  # What older apps always send.
        {"bot_speed": None},  # Follow the voice again.
    ]
    async with handler.quest_manager:
        for n, update in enumerate(updates, 1):
            await handler.update_session(ora.SessionConfig.model_validate(update))
            reply = start_reply(handler)
            reply.answer_ready.set()
            assert await handler.start_up_tts(reply) is not None
            async with asyncio.timeout(2):
                while len(template.calls) < n:
                    await asyncio.sleep(0.01)
    assert [c["speech_rate"] for c in template.calls] == [1.3, 1.3, 1.3, None]
