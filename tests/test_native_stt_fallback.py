import asyncio
from collections.abc import Callable

import pytest

from bawthub.stt import speech_to_text


@pytest.mark.asyncio
async def test_native_failure_selects_vosk_only_before_audio(
    monkeypatch: pytest.MonkeyPatch,
):
    monkeypatch.setattr(speech_to_text, "STT_FALLBACK_SERVER", "ws://cpu-stt:8080")
    calls: list[str] = []

    async def find(
        service: str,
        factory: Callable[[str], speech_to_text.SpeechToText],
        **_kwargs: object,
    ) -> speech_to_text.SpeechToText:
        calls.append(service)
        if service == "stt":
            raise OSError("native host unavailable")
        return factory("ws://cpu-stt:8080")

    monkeypatch.setattr(speech_to_text, "find_instance", find)
    connection = await speech_to_text.connect_stt()
    assert calls == ["stt", "stt-fallback"]
    assert connection.provider == "vosk"
    assert connection.sent_samples == 0


@pytest.mark.asyncio
@pytest.mark.parametrize("cancelled", [False, True])
async def test_native_ready_and_cancellation_never_try_fallback(
    monkeypatch: pytest.MonkeyPatch, cancelled: bool
):
    monkeypatch.setattr(speech_to_text, "STT_FALLBACK_SERVER", "ws://cpu-stt:8080")
    ready = speech_to_text.SpeechToText(
        "ws://host.docker.internal:8088", provider="kyutai-mlx"
    )

    async def find(
        service: str,
        _factory: Callable[[str], speech_to_text.SpeechToText],
        **_kwargs: object,
    ) -> speech_to_text.SpeechToText:
        assert service == "stt"
        if cancelled:
            raise asyncio.CancelledError
        return ready

    monkeypatch.setattr(speech_to_text, "find_instance", find)
    if cancelled:
        with pytest.raises(asyncio.CancelledError):
            await speech_to_text.connect_stt()
    else:
        assert await speech_to_text.connect_stt() is ready
