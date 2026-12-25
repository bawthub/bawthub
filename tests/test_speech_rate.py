"""TASK-2788: the call's speech speed reaches only providers that honour it."""

from __future__ import annotations

import asyncio
from typing import Any

import pydantic
import pytest

import bawthub.handler as handler_mod
import bawthub.openai_realtime_api_events as ora
from bawthub.handler import BawtHubHandler
from bawthub.tts.azure_provider import AzureTTSProvider, speech_rate_attr
from tests.call_reply import start_reply


def test_rate_attr_is_relative_percent() -> None:
    assert speech_rate_attr(None) is None
    assert speech_rate_attr(1.0) is None
    assert speech_rate_attr(1.15) == "+15%"
    assert speech_rate_attr(0.8) == "-20%"


def test_session_bounds_speech_rate() -> None:
    assert ora.SessionConfig(allow_recording=False, speech_rate=1.3).speech_rate == 1.3
    with pytest.raises(pydantic.ValidationError):
        ora.SessionConfig(allow_recording=False, speech_rate=5)


def test_azure_session_carries_the_rate() -> None:
    template = AzureTTSProvider(speech_key="k", speech_region="r")
    assert template.supports_speech_rate is True
    session = template.new_session(voice="en-US-SampleNeural", speech_rate=1.15)
    assert vars(session)["_speech_rate"] == 1.15


class _Session:
    async def __aenter__(self) -> "_Session":
        return self

    async def __aexit__(self, *_: Any) -> None:
        return None


class _Template:
    def __init__(self, name: str, supports: bool) -> None:
        self.provider_name = name
        self.supports_speech_rate = supports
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


async def _kwargs_for(
    monkeypatch: pytest.MonkeyPatch, template: _Template
) -> dict[str, Any]:
    monkeypatch.setattr(handler_mod, "get_registry", lambda: _Registry(template))
    handler = BawtHubHandler()
    handler.tts_voice = "sample-voice"
    await handler.update_session(
        ora.SessionConfig(allow_recording=False, speech_rate=1.3)
    )
    assert handler.speech_rate == 1.3

    async def idle_loop(*_: Any) -> None:
        await asyncio.sleep(0)

    handler._tts_loop = idle_loop  # type: ignore[method-assign]
    async with handler.quest_manager:
        reply = start_reply(handler)
        reply.answer_ready.set()
        quest = await handler.start_up_tts(reply)
        assert quest is not None
        for _ in range(50):
            if template.calls:
                break
            await asyncio.sleep(0.01)
    return template.calls[0]


@pytest.mark.asyncio
async def test_rate_goes_to_a_supporting_provider(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    kwargs = await _kwargs_for(monkeypatch, _Template("azure", True))
    assert kwargs["speech_rate"] == 1.3


@pytest.mark.asyncio
async def test_rate_is_withheld_from_other_providers(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    kwargs = await _kwargs_for(monkeypatch, _Template("pocket", False))
    assert "speech_rate" not in kwargs
