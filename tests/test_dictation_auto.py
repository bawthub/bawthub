"""TASK-4823: dictation sends by itself when the speaker stops, and only then."""

import asyncio
import json
from collections.abc import AsyncIterator
from types import SimpleNamespace

import numpy as np
import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from bawthub.constants import SAMPLE_RATE
from bawthub.stt import dictation_auto, dictation_route
from bawthub.stt.dictation_auto import AutoSend
from bawthub.stt.dictation_context import ChatContext
from bawthub.stt.speech_to_text import STTMarkerMessage, STTWordMessage
from bawthub.transcript_cleanup import Cleanup

FRAME = SAMPLE_RATE // 10
VOICE = np.full(FRAME, 0.2, np.float32)
QUIET = np.zeros(FRAME, np.float32)
FAINT = np.full(FRAME, 0.02, np.float32)


@pytest.fixture(autouse=True)
def short_review(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(dictation_auto, "DICTATION_REVIEW_SEC", 0.03)
    monkeypatch.setattr(dictation_auto, "REVIEW_RESUME_GRACE_SEC", 0.03)


class Mic:
    """An AutoSend fed by hand: a tenth of a second of sound at a time."""

    def __init__(self, text: str = "Move the panel.") -> None:
        self.stt = SimpleNamespace(
            provider="moshi",
            sent_samples=0,
            pause_prediction=SimpleNamespace(value=1.0),
        )
        self.text = text
        self.reads = 0
        self.fails = False
        self.write_sec = 0.0
        self.frames: list[dict[str, object]] = []
        self.auto = AutoSend(self.stt, self._read, self._send)  # type: ignore[arg-type]

    async def _read(self) -> str:
        self.reads += 1
        if self.fails:
            raise RuntimeError("no service")
        return self.text

    async def _send(self, frame: dict[str, object]) -> None:
        if self.write_sec:
            await asyncio.sleep(self.write_sec)
        self.frames.append(frame)

    async def hear(self, sound: np.ndarray, seconds: float, pause: float) -> None:
        self.stt.pause_prediction.value = pause
        for _ in range(round(seconds * 10)):
            self.stt.sent_samples += FRAME
            await self.auto.hear_audio(sound)
            await asyncio.sleep(0)

    async def say(self, *words: str) -> None:
        for word in words:
            await self.hear(VOICE, 0.3, 0.0)
            at = self.stt.sent_samples / SAMPLE_RATE - 0.1
            assert await self.auto.hear_word(word, at)

    @property
    def sent(self) -> bool:
        return self.auto.message.done() and not self.auto.message.cancelled()

    @property
    def shown(self) -> list[object]:
        return [f["type"] for f in self.frames]


@pytest.mark.asyncio
async def test_a_pause_shows_the_final_words_and_then_sends_them() -> None:
    mic = Mic()
    await mic.say("Move", "the", "panel.")
    await mic.hear(QUIET, 0.5, 1.0)
    assert mic.frames == []
    await mic.hear(QUIET, 1.0, 1.0)
    assert mic.frames == [
        {"type": "checking"},
        {"type": "review", "text": "Move the panel.", "seconds": 0.03},
    ]
    assert not mic.sent
    assert await asyncio.wait_for(mic.auto.message, 1) == "Move the panel."


@pytest.mark.asyncio
async def test_there_are_three_seconds_to_cancel(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.undo()
    mic = Mic()
    await mic.say("Move", "the", "panel.")
    await mic.hear(QUIET, 1.5, 1.0)
    assert mic.frames[-1]["seconds"] == 3
    await asyncio.sleep(1.5)
    assert not mic.sent
    mic.auto.close()


@pytest.mark.asyncio
async def test_a_word_that_ends_the_review_is_in_the_next_one() -> None:
    mic = Mic()
    await mic.say("Move", "the", "panel.")
    await mic.hear(QUIET, 1.5, 1.0)
    mic.write_sec = 0.01
    at = mic.stt.sent_samples / SAMPLE_RATE
    word = asyncio.create_task(mic.auto.hear_word("Thanks.", at))
    await asyncio.sleep(0)
    await mic.auto.hear_audio(QUIET)
    await word
    assert mic.reads == 1
    assert mic.shown == ["checking", "review", "listening"]


@pytest.mark.asyncio
async def test_an_unfinished_sentence_waits_longer() -> None:
    mic = Mic()
    await mic.say("Move", "it", "because")
    await mic.hear(QUIET, 4.0, 1.0)
    assert mic.reads == 0
    await mic.hear(QUIET, 1.5, 1.0)
    assert mic.shown == ["checking", "review"]


@pytest.mark.parametrize("by_word", [True, False])
@pytest.mark.asyncio
async def test_talking_on_takes_the_message_back(by_word: bool) -> None:
    mic = Mic()
    await mic.say("Move", "the", "panel.")
    await mic.hear(QUIET, 1.5, 1.0)
    if by_word:
        at = mic.stt.sent_samples / SAMPLE_RATE
        await mic.auto.hear_word("Then", at)
    else:
        await mic.hear(VOICE, 0.1, 0.2)
    await asyncio.sleep(0.1)
    assert mic.shown == ["checking", "review", "listening"]
    assert not mic.sent
    mic.text = "Move the panel. Then stop."
    await mic.say("stop.")
    await mic.hear(QUIET, 1.5, 1.0)
    assert await asyncio.wait_for(mic.auto.message, 1) == mic.text


@pytest.mark.asyncio
async def test_a_voice_at_the_last_moment_gets_the_grace_to_stop_it(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    # Long enough that a busy machine can't run out the grace before the look.
    monkeypatch.setattr(dictation_auto, "DICTATION_REVIEW_SEC", 0.3)
    monkeypatch.setattr(dictation_auto, "REVIEW_RESUME_GRACE_SEC", 0.5)
    mic = Mic()
    await mic.say("Move", "the", "panel.")
    await mic.hear(QUIET, 1.5, 1.0)
    await mic.hear(VOICE, 0.1, 1.0)
    await asyncio.sleep(0.4)
    assert not mic.sent
    await mic.hear(VOICE, 0.1, 0.2)
    await asyncio.sleep(0.6)
    assert mic.shown == ["checking", "review", "listening"]
    assert not mic.sent


@pytest.mark.asyncio
async def test_nothing_worth_sending_is_never_sent_or_asked_twice() -> None:
    mic = Mic(text="")
    await mic.hear(QUIET, 10.0, 1.0)
    assert mic.reads == 0
    await mic.say("Um", "so", "yeah.")
    await mic.hear(QUIET, 10.0, 1.0)
    assert (mic.reads, mic.shown, mic.sent) == (1, ["checking", "listening"], False)
    mic.frames.clear()
    mic.text = "Move the panel."
    await mic.say("Move", "the", "panel.")
    await mic.hear(QUIET, 1.5, 1.0)
    assert mic.shown == ["checking", "review"]


@pytest.mark.asyncio
async def test_a_quiet_voice_in_the_room_neither_joins_nor_holds_the_message() -> None:
    mic = Mic()
    await mic.say("Move", "the", "panel.")
    await mic.hear(QUIET, 0.5, 1.0)
    await mic.hear(FAINT, 1.0, 1.0)
    at = mic.stt.sent_samples / SAMPLE_RATE - 0.3
    assert not await mic.auto.hear_word("Tonight", at)
    assert not await mic.auto.in_callers_voice([(at, at + 0.2)], True)
    assert await mic.auto.in_callers_voice([(0.2, 0.4)], True)
    assert await asyncio.wait_for(mic.auto.message, 1) == "Move the panel."


@pytest.mark.asyncio
async def test_a_stop_during_the_review_sends_nothing_by_itself() -> None:
    mic = Mic()
    await mic.say("Move", "the", "panel.")
    await mic.hear(QUIET, 1.5, 1.0)
    mic.auto.close()
    await asyncio.sleep(0.1)
    assert not mic.sent


@pytest.mark.asyncio
async def test_a_failed_reading_leaves_the_words_for_the_send_button() -> None:
    mic = Mic()
    mic.fails = True
    await mic.say("Move", "the", "panel.")
    await mic.hear(QUIET, 3.0, 1.0)
    assert (mic.shown, mic.sent) == (["checking", "listening"], False)


@pytest.mark.asyncio
async def test_a_message_that_is_not_for_the_bot_is_not_sent(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    drop = False

    async def clean(text: str, *_: object) -> Cleanup:
        return Cleanup(text + ".", drop=drop)

    monkeypatch.setattr(dictation_route, "clean_transcript", clean)
    monkeypatch.setattr(dictation_route.stt_final_pass, "configured", lambda: False)
    clip = dictation_route.DictationClip()
    auto = Mic().auto
    read = dictation_route.text_so_far
    assert await read(["move", "it"], clip, ChatContext(), auto) == "move it."
    assert await read([], clip, ChatContext(), auto) == ""
    drop = True
    assert await read(["move", "it"], clip, ChatContext(), auto) == ""


class FakeSTT:
    """Hears three words, one per frame, then silence."""

    provider = "moshi"
    delay_sec = 0.1

    def __init__(self) -> None:
        self.sent_samples = 0
        self.pause_prediction = SimpleNamespace(value=0.0)
        self.out: asyncio.Queue[STTWordMessage | STTMarkerMessage] = asyncio.Queue()
        self.words = ["move", "the", "panel."]

    async def send_audio(self, pcm: np.ndarray) -> None:
        self.sent_samples += pcm.size
        if self.words:
            word = self.words.pop(0)
            at = self.sent_samples / SAMPLE_RATE
            self.out.put_nowait(STTWordMessage(type="Word", text=word, start_time=at))
        else:
            self.pause_prediction.value = 1.0

    async def send_marker(self, id: int) -> None:
        self.out.put_nowait(STTMarkerMessage(type="Marker", id=id))

    async def __aiter__(self) -> AsyncIterator[STTWordMessage | STTMarkerMessage]:
        while True:
            yield await self.out.get()

    async def shutdown(self) -> None:
        pass


@pytest.mark.parametrize(
    ("query", "stop", "expected"),
    [
        ("&auto=1", False, ["checking", "review", "done"]),
        ("&auto=1", True, ["done"]),
        ("", True, ["done"]),
    ],
)
def test_the_socket(
    monkeypatch: pytest.MonkeyPatch, query: str, stop: bool, expected: list[str]
) -> None:
    async def connect() -> FakeSTT:
        return FakeSTT()

    async def clean(text: str, *_: object) -> Cleanup:
        return Cleanup(text.capitalize())

    async def settings() -> object:
        return SimpleNamespace(words=())

    monkeypatch.setattr(dictation_route, "connect_stt", connect)
    monkeypatch.setattr(dictation_route, "clean_transcript", clean)
    monkeypatch.setattr(dictation_route.stt_final_pass, "configured", lambda: False)
    monkeypatch.setattr(dictation_route.stt_final_pass, "settings", settings)
    app = FastAPI()
    app.include_router(dictation_route.router)
    voice = (np.full(FRAME, 6000, "<i2")).tobytes()
    quiet = bytes(2 * FRAME)
    with TestClient(app).websocket_connect(
        f"/v1/stt/dictate?format=pcm16{query}"
    ) as ws:
        assert ws.receive_json() == {"type": "ready"}
        heard = []
        for _ in range(3):
            ws.send_bytes(voice)
            heard.append(ws.receive_json()["text"])
        assert heard == ["move", "the", "panel."]
        if stop:
            ws.send_text(json.dumps({"type": "stop"}))
        else:
            for _ in range(20):
                ws.send_bytes(quiet)
        frames = [ws.receive_json() for _ in expected]
    assert [f["type"] for f in frames] == expected
    assert frames[-1]["text"] == "Move the panel."
    assert frames[-1].get("send", False) is not stop
