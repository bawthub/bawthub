"""Strict stored-speech rendering; fake provider, no live synthesis."""

import io
import wave

import pytest
from fastapi import HTTPException

from bawthub.tts import render_route
from bawthub.tts.base_provider import TTSAudioChunk
from bawthub.tts.utterance import VoiceUnavailableError


@pytest.fixture
def anyio_backend():
    return "asyncio"


@pytest.mark.anyio
async def test_strict_voice_and_pcm_wav(monkeypatch: pytest.MonkeyPatch):
    async def stream(voice: str, text: str, **kwargs: bool):
        assert voice == "test-voice"
        assert text == "hello"
        assert kwargs == {"strict": True}
        yield TTSAudioChunk(pcm=[0.0] * 2400, sample_rate=48000)

    monkeypatch.setattr(render_route, "stream_utterance", stream)
    result = await render_route.render_speech(
        render_route.SpeechRenderRequest(voice="test-voice", text="hello")
    )
    assert result.media_type == "audio/wav"
    with wave.open(io.BytesIO(result.body), "rb") as wav:
        assert wav.getnchannels() == 1
        assert wav.getsampwidth() == 2
        assert wav.getnframes() == 2400
        assert wav.getframerate() == 48000


@pytest.mark.anyio
@pytest.mark.parametrize(
    "error,status",
    [
        (VoiceUnavailableError("bad", "unavailable"), 503),
        (TimeoutError(), 504),
        (RuntimeError("secret"), 502),
    ],
)
async def test_render_errors_do_not_fallback_or_expose_provider_details(
    monkeypatch: pytest.MonkeyPatch, error: Exception, status: int
):
    async def stream(*args: object, **kwargs: object):
        raise error
        yield

    monkeypatch.setattr(render_route, "stream_utterance", stream)
    with pytest.raises(HTTPException) as caught:
        await render_route.render_speech(
            render_route.SpeechRenderRequest(voice="test", text="hello")
        )
    assert caught.value.status_code == status
    assert "secret" not in caught.value.detail


@pytest.mark.anyio
async def test_empty_audio_and_blank_text_rejected(monkeypatch: pytest.MonkeyPatch):
    async def stream(*args: object, **kwargs: object):
        if False:
            yield

    monkeypatch.setattr(render_route, "stream_utterance", stream)
    with pytest.raises(HTTPException) as caught:
        await render_route.render_speech(
            render_route.SpeechRenderRequest(voice="test", text="hello")
        )
    assert caught.value.status_code == 502
    with pytest.raises(HTTPException) as caught:
        await render_route.render_speech(
            render_route.SpeechRenderRequest(voice="test", text=" ")
        )
    assert caught.value.status_code == 422
