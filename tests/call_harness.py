"""A whole voice call in one process, for tests of what a caller experiences.

The real ``/v1/realtime`` route runs on an in-memory browser socket. Only the
other machines are faked: a speech recognizer that speaks the real protocol,
llm-bawt's HTTP routes, and a speech engine. Nothing inside the call is patched,
so a test here fails when the call itself breaks.

The caller's microphone runs far faster than real time; the call measures
silence and pauses by the audio it receives, so a turn ends in milliseconds.
"""

from __future__ import annotations

import asyncio
import base64
import collections
import contextlib
import json
from collections.abc import AsyncGenerator, AsyncIterator, Callable, MutableMapping
from types import SimpleNamespace
from typing import Any

import httpx
import msgpack
import numpy as np
import pytest
import websockets
from fastapi import WebSocket

import bawthub.main_websocket as ws
from bawthub.bot_profile import call_bot_profile
from bawthub.constants import SAMPLE_RATE, SAMPLES_PER_FRAME
from bawthub.stt.speech_to_text import SpeechToText
from bawthub.tts import registry as tts_registry
from bawthub.tts.base_provider import (
    BaseTTSProvider,
    TTSAudioChunk,
    TTSMessage,
    TTSWordTiming,
    VoiceInfo,
)
from bawthub.tts.registry import TTSProviderRegistry
from bawthub.tts.settings import store as tts_settings

FRAMES_PER_WORD = 5
_QUIET = np.zeros(SAMPLES_PER_FRAME, dtype=np.int16)
_LOUD = (
    8000 * np.sin(np.arange(SAMPLES_PER_FRAME) * 2 * np.pi * 220 / SAMPLE_RATE)
).astype(np.int16)
_FAR = _LOUD // 12  # 21 dB down: a TV across the room

Event = dict[str, Any]
Piece = str | asyncio.Event | dict[str, Any]


class FakeRecognizer:
    """A Moshi STT server: one Step per frame, and the words that are in the audio.

    A spoken frame's first sample is the number of its word, so audio that is
    played again gives the same words again.
    """

    def __init__(self) -> None:
        self.words: list[str] = []
        self.connections: set[websockets.ServerConnection] = set()
        self.calls = 0
        self.slots = 2  # connections it takes at once; more are refused
        self.refused = 0
        # Connections that still take audio but give no more words.
        self.silent: set[websockets.ServerConnection] = set()
        self.silent_pause = 1.0  # the pause score they give meanwhile
        self.junk = ""  # said once by each of them instead of what it was sent

    def go_silent(self) -> None:
        self.silent |= self.connections

    async def serve(self, client: websockets.ServerConnection) -> None:
        if len(self.connections) >= self.slots:
            self.refused += 1
            full = {"type": "Error", "message": "no free channels"}
            await client.send(msgpack.packb(full))
            return
        self.calls += 1
        self.connections.add(client)
        steps = given = 0
        junk_given = False
        try:
            await client.send(msgpack.packb({"type": "Ready"}))
            async for raw in client:
                message = msgpack.unpackb(raw)  # type: ignore[arg-type]
                if message["type"] == "Marker":
                    await client.send(msgpack.packb(message))
                if message["type"] != "Audio":
                    continue
                loud = max(message["pcm"]) > 0.015
                if loud and client not in self.silent:
                    number = round(message["pcm"][0] * 32768)
                    if given < number <= len(self.words):
                        given = number
                        word = {
                            "type": "Word",
                            "text": self.words[number - 1],
                            "start_time": steps * SAMPLES_PER_FRAME / SAMPLE_RATE,
                        }
                        await client.send(msgpack.packb(word))
                elif loud and self.junk and not junk_given:
                    junk_given = True
                    word = {
                        "type": "Word",
                        "text": self.junk,
                        "start_time": steps * SAMPLES_PER_FRAME / SAMPLE_RATE,
                    }
                    await client.send(msgpack.packb(word))
                pause = 0.0 if loud else 1.0
                if client in self.silent:
                    pause = self.silent_pause
                step = {"type": "Step", "step_idx": steps, "prs": [pause] * 4}
                await client.send(msgpack.packb(step))
                steps += 1
        except websockets.ConnectionClosed:
            pass
        finally:
            self.connections.discard(client)

    async def drop(self) -> None:
        """Close every connection the way a restarting server does."""
        for client in list(self.connections):
            await client.close(code=1011)


class FakeBots:
    """llm-bawt: answers each message with the next scripted reply."""

    def __init__(self) -> None:
        #: Each reply is its text pieces (an asyncio.Event holds the stream until it
        #: is set; a dict is one of llm-bawt's own frames) or an HTTP status that
        #: refuses the message.
        self.replies: collections.deque[list[Piece] | int] = collections.deque()
        self.usual: list[Piece] = ["Okay."]
        self.heard: list[str] = []
        self.settings: dict[str, Any] = {}  # the bot's own
        self.asked: list[dict[str, Any]] = []  # each message's whole request
        self.saved: list[dict[str, Any]] = []  # call lines kept in the chat
        # What Narrator says for text that waited; None: the model fails.
        self.retells: str | None = None
        self.retold: list[dict[str, Any]] = []
        self.screen: dict[str, Any] | None = None  # what words ask the screen to do
        self.shown: list[dict[str, Any]] = []  # what the call did there by itself
        self.shown_after: asyncio.Event | None = None  # holds that until it is set
        self.acted = 0  # those finished
        self.refuses_screen = False
        self.decides_after: asyncio.Event | None = None
        self.decided = 0
        self.cuts: list[str] = []  # replies shortened to what was heard
        self.open_streams = 0

    async def handle(self, request: httpx.Request) -> httpx.Response:
        if request.url.path.endswith("/profile"):
            return httpx.Response(
                200, json={"slug": "fixture", "settings": self.settings}
            )
        if request.url.path.endswith("/live-voice/lines"):
            self.saved.append(json.loads(request.content))
            return httpx.Response(200, json={})
        if request.url.path.endswith("/live-voice/retell"):
            self.retold.append(json.loads(request.content))
            if self.retells is None:
                return httpx.Response(503, json={"detail": "fixture failure"})
            return httpx.Response(200, json={"say": self.retells})
        if request.url.path.endswith("/screen/decide"):
            self.decided += 1
            choice = self.screen
            if self.decides_after is not None:
                await self.decides_after.wait()
            return httpx.Response(200, json={"choice": choice})
        if request.url.path.endswith("/screen/act"):
            if self.refuses_screen:
                return httpx.Response(503, json={})
            self.shown.append(json.loads(request.content))
            if self.shown_after is not None:
                await self.shown_after.wait()
            self.acted += 1
            return httpx.Response(200, json={"say": "It's open."})
        if request.url.path.endswith("/heard"):
            self.cuts.append(request.url.path)
            return httpx.Response(200, json={})
        if not request.url.path.endswith("/chat/completions"):
            return httpx.Response(404, json={})
        body = json.loads(request.content)
        self.asked.append(body)
        self.heard.append(body["messages"][-1]["content"])
        reply = self.replies.popleft() if self.replies else self.usual
        if isinstance(reply, int):
            return httpx.Response(reply, json={"detail": "fixture refusal"})
        return httpx.Response(200, stream=_ReplyStream(self, reply))


class _ReplyStream(httpx.AsyncByteStream):
    """One streamed answer, open until the call closes the connection."""

    def __init__(self, bots: FakeBots, reply: list[Piece]) -> None:
        self._bots = bots
        self._reply = reply
        bots.open_streams += 1

    async def __aiter__(self) -> AsyncIterator[bytes]:
        for piece in self._reply:
            if isinstance(piece, asyncio.Event):
                await piece.wait()
                continue
            if isinstance(piece, dict):
                yield f": llm-bawt-event {json.dumps(piece)}\n\n".encode()
                continue
            chunk = {"choices": [{"delta": {"content": piece}}]}
            yield f"data: {json.dumps(chunk)}\n\n".encode()
        yield b"data: [DONE]\n\n"

    async def aclose(self) -> None:
        self._bots.open_streams -= 1


class FakeSpeech(BaseTTSProvider):
    """Speaks every word as ``word_s`` seconds of audio, as soon as it can.

    A sentence's last word is timed ``overrun_s`` past that, as Moshi does.
    """

    up = True
    word_s = 0.1
    overrun_s = 0.0

    def __init__(self) -> None:
        self._words: asyncio.Queue[str | None] = asyncio.Queue()

    @property
    def provider_name(self) -> str:
        return "fixture"

    @property
    def available_voices(self) -> list[VoiceInfo]:
        return []

    async def _probe_availability(self) -> bool:
        return self.up

    def new_session(self, *, voice: str | None = None, **_: Any) -> FakeSpeech:
        session = FakeSpeech()
        session.word_s, session.overrun_s = self.word_s, self.overrun_s
        return session

    async def _connect(self) -> None:
        pass

    async def _disconnect(self) -> None:
        self._words.put_nowait(None)

    async def send(self, text: str) -> None:
        self._words.put_nowait(text)

    async def send_eos(self) -> None:
        self._words.put_nowait(None)

    async def __aiter__(self) -> AsyncIterator[TTSMessage]:
        at = 0.0
        while (word := await self._words.get()) is not None:
            pcm = [0.1] * int(self.word_s * SAMPLE_RATE)
            stop = at + self.word_s + (self.overrun_s if word.endswith(".") else 0.0)
            yield TTSWordTiming(text=word, start_s=at, stop_s=stop)
            yield TTSAudioChunk(pcm=pcm, sample_rate=SAMPLE_RATE)
            at += self.word_s


class Call:
    """The caller's side: a phone with a microphone, a screen and buttons."""

    def __init__(self) -> None:
        self.recognizer = FakeRecognizer()
        self.bots = FakeBots()
        self.speech = FakeSpeech()
        self.events: list[Event] = []
        self.closed: Event | None = None
        self._changed = asyncio.Event()
        self._to_server: asyncio.Queue[Event] = asyncio.Queue()
        self._mic: collections.deque[np.ndarray] = collections.deque()
        self._route: asyncio.Task[None] | None = None

    def send(self, type: str, **fields: Any) -> None:
        text = json.dumps({"type": type, **fields})
        self._to_server.put_nowait({"type": "websocket.receive", "text": text})

    def say(self, words: str, *, far: bool = False) -> None:
        for word in words.split():
            self.recognizer.words.append(word)
            spoken = (_FAR if far else _LOUD).copy()
            spoken[0] = len(self.recognizer.words)
            self._mic.extend([spoken] * FRAMES_PER_WORD)

    def rest(self, seconds: float) -> None:
        self._mic.extend([_QUIET] * round(seconds * SAMPLE_RATE / SAMPLES_PER_FRAME))

    def stop_talking(self) -> None:
        """Leave the rest of what was queued unsaid."""
        self._mic.clear()

    def unsaid_frames(self) -> int:
        """How much of what was queued the microphone has yet to send."""
        return len(self._mic)

    async def hang_up(self) -> None:
        """Close the page, and return once the server has let go of the call."""
        assert self._route is not None
        self._to_server.put_nowait({"type": "websocket.disconnect", "code": 1000})
        await asyncio.wait_for(asyncio.shield(self._route), 5)

    async def until(self, met: Callable[[], Any], what: str) -> None:
        """Wait until ``met()``; it is checked again after every server event."""
        try:
            async with asyncio.timeout(8):
                while not met():
                    self._changed.clear()
                    with contextlib.suppress(TimeoutError):
                        await asyncio.wait_for(self._changed.wait(), 0.02)
        except TimeoutError:
            seen = [e["type"] for e in self.events if "audio" not in e["type"]]
            pytest.fail(f"never happened: {what}; events: {seen[-25:]}")

    async def event(self, type: str, after: int = 0, **fields: Any) -> int:
        """Wait for an event with these fields; returns the place after it."""

        def place() -> int | None:
            for i, seen in enumerate(self.events[after:], after + 1):
                if seen["type"] == type and fields.items() <= seen.items():
                    return i
            return None

        await self.until(place, f"{type} {fields or ''}")
        found = place()
        assert found is not None
        return found

    async def listening(self, after: int = 0) -> int:
        """Wait until the turn is the caller's again."""
        return await self.event("bawthub.conversation_state", after, state="listening")

    def _words(self, type: str, after: int) -> str:
        return " ".join(
            e["delta"].strip() for e in self.events[after:] if e["type"] == type
        )

    def transcript(self, after: int = 0) -> str:
        """What the caller's screen shows them saying."""
        return self._words("conversation.item.input_audio_transcription.delta", after)

    def reply(self, after: int = 0) -> str:
        return self._words("response.text.delta", after)

    def reply_seconds(self, after: int = 0) -> float:
        audio = [e for e in self.events[after:] if e["type"] == "response.audio.delta"]
        size = sum(len(base64.b64decode(e["delta"])) for e in audio)
        return size / 2 / SAMPLE_RATE

    async def _receive(self) -> Event:
        return await self._to_server.get()

    async def _send(self, message: MutableMapping[str, Any]) -> None:
        if message["type"] == "websocket.send":
            self.events.append(json.loads(message["text"]))
        elif message["type"] == "websocket.close":
            self.closed = dict(message)
        self._changed.set()

    async def _microphone(self) -> None:
        while True:
            frame = self._mic.popleft() if self._mic else _QUIET
            audio = base64.b64encode(frame.tobytes()).decode()
            self.send("input_audio_buffer.append", audio=audio)
            await asyncio.sleep(0.002)


@contextlib.asynccontextmanager
async def voice_call(
    monkeypatch: pytest.MonkeyPatch,
    configure: Callable[[Call], None] | None = None,
    **session: Any,
) -> AsyncGenerator[Call]:
    """A connected call, ready for the caller to speak.

    ``configure`` runs before the call starts; ``session`` adds to the page's
    first ``session.update``.
    """
    call = Call()
    if configure is not None:
        configure(call)

    real_client = httpx.AsyncClient

    def http_client(**kwargs: Any) -> httpx.AsyncClient:
        kwargs["transport"] = httpx.MockTransport(call.bots.handle)
        return real_client(**kwargs)

    speech = TTSProviderRegistry(default_provider="fixture")
    speech.register(call.speech)
    monkeypatch.setattr(httpx, "AsyncClient", http_client)
    monkeypatch.setattr(tts_registry, "_registry", speech)
    settings_store = tts_settings.TtsSettingsStore(tts_settings.MemoryRepository())
    monkeypatch.setattr(tts_settings, "_store", settings_store)

    async def healthy() -> SimpleNamespace:
        return SimpleNamespace(realtime_ready=True, stt_up=True)

    monkeypatch.setattr(ws, "get_health", healthy)
    monkeypatch.setattr(ws, "call_bot_profile", call_bot_profile)

    async with websockets.serve(call.recognizer.serve, "127.0.0.1", 0) as server:
        port = next(iter(server.sockets)).getsockname()[1]

        async def connect_stt() -> SpeechToText:
            stt = SpeechToText(f"ws://127.0.0.1:{port}", provider="moshi")
            await stt.start_up()
            return stt

        monkeypatch.setattr("bawthub.stt_link.connect_stt", connect_stt)
        scope = {
            "type": "websocket",
            "path": "/v1/realtime",
            "query_string": b"format=pcm16",
            "headers": [],
            "subprotocols": ["realtime"],
        }
        call._to_server.put_nowait({"type": "websocket.connect"})  # pyright: ignore[reportPrivateUsage]
        socket = WebSocket(scope, call._receive, call._send)  # pyright: ignore[reportPrivateUsage]
        route = asyncio.create_task(ws.websocket_route(socket))
        call._route = route  # pyright: ignore[reportPrivateUsage]
        settings = {
            "allow_recording": False,
            "bot_id": "fixture",
            "user_id": "caller",
            "review_seconds": 0,
            "quiet_check_seconds": 0,
            **session,
        }
        call.send("session.update", session=settings)
        mic = asyncio.create_task(call._microphone())  # pyright: ignore[reportPrivateUsage]
        try:
            await call.event("session.updated")
            yield call
            if not route.done():
                await call.hang_up()
        finally:
            for task in (mic, route):
                task.cancel()
            await asyncio.gather(mic, route, return_exceptions=True)
