"""Long text is spoken as several Moshi sessions, one after another (TASK-3834)."""

import asyncio
from types import SimpleNamespace

import msgpack
import pytest
import websockets

from bawthub.constants import SAMPLE_RATE
from bawthub.exceptions import MissingServiceAtCapacity, MissingServiceUnavailable
from bawthub.tts import moshi_provider
from bawthub.tts.base_provider import TTSAudioChunk, TTSWordTiming
from bawthub.tts.moshi_provider import (
    SESSION_MAX_CHARS,
    SESSION_MIN_CHARS,
    MoshiTTSProvider,
    session_break,
)

SENTENCE = "The quick brown fox jumps over the lazy dog again. "


class _Session:
    """Speaks 0.1 s and one word timing per text frame, then closes on EOS."""

    def __init__(self) -> None:
        self.texts: list[str] = []
        self.closed = False
        self._out: asyncio.Queue[bytes | None] = asyncio.Queue()

    async def send(self, payload: bytes) -> None:
        msg = msgpack.unpackb(payload)
        if msg["type"] == "Eos":
            self._out.put_nowait(None)
            return
        start = len(self.texts) * 0.1
        self.texts.append(msg["text"])
        word = {"type": "Text", "text": "w", "start_s": start, "stop_s": start + 0.1}
        self._out.put_nowait(msgpack.packb(word))
        pcm = [0.0] * (SAMPLE_RATE // 10)
        self._out.put_nowait(msgpack.packb({"type": "Audio", "pcm": pcm}))

    async def recv(self, decode: bool | None = None) -> bytes:
        item = await self._out.get()
        if item is None:
            self.closed = True
            raise websockets.ConnectionClosedOK(None, None)
        return item

    async def close(self) -> None:
        self.closed = True


def _provider(monkeypatch: pytest.MonkeyPatch, busy: int = 0, paced: bool = False):
    sessions: list[_Session] = []
    refusals = [busy]

    async def dial(self: MoshiTTSProvider) -> _Session:
        assert all(s.closed for s in sessions), "two sessions open at once"
        if sessions and refusals[0]:
            refusals[0] -= 1
            raise MissingServiceAtCapacity("tts")
        sessions.append(_Session())
        return sessions[-1]

    monkeypatch.setattr(MoshiTTSProvider, "_dial", dial)
    monkeypatch.setattr(moshi_provider, "_NEXT_SESSION_RETRY_S", 0.01)
    return MoshiTTSProvider(paced=paced), sessions


async def _speak(provider: MoshiTTSProvider, fragments: list[str]):
    provider.websocket = await provider._dial()  # type: ignore[assignment]

    async def feed() -> None:
        for fragment in fragments:
            await provider.send(fragment)
            await asyncio.sleep(0)
        await provider.send_eos()

    feeder = asyncio.create_task(feed())
    out = [msg async for msg in provider]
    await feeder
    return out


@pytest.mark.parametrize("paced", [False, True])
@pytest.mark.parametrize("whole", [False, True])
def test_long_text_continues_in_new_sessions(
    monkeypatch: pytest.MonkeyPatch, whole: bool, paced: bool
):
    text = SENTENCE * 20
    fragments = [text] if whole else [f" {word}" for word in text.split()]
    provider, sessions = _provider(monkeypatch, busy=2, paced=paced)
    if whole or not paced:  # word-by-word paced audio would take 20 s
        out = asyncio.run(_speak(provider, fragments))
    else:
        out = asyncio.run(_speak(provider, fragments[:70]))
        text = " ".join(text.split()[:70])
    assert len(sessions) > 1
    assert " ".join(" ".join(s.texts) for s in sessions).split() == text.split()
    for session in sessions[:-1]:
        spoken = " ".join(session.texts)
        assert spoken.endswith("again.")
        assert SESSION_MIN_CHARS - 5 <= len(spoken) <= SESSION_MAX_CHARS
    words = [m.start_s for m in out if isinstance(m, TTSWordTiming)]
    assert words == pytest.approx([i * 0.1 for i in range(len(words))])
    assert len([m for m in out if isinstance(m, TTSAudioChunk)]) == len(words)


def test_a_full_server_never_cuts_a_reply_off_midway(monkeypatch: pytest.MonkeyPatch):
    provider, sessions = _provider(monkeypatch, busy=30)
    monkeypatch.setattr(moshi_provider, "_NEXT_SESSION_WAIT_S", 0.0)
    asyncio.run(_speak(provider, [SENTENCE * 20]))
    spoken = " ".join(" ".join(s.texts) for s in sessions)
    assert spoken.split() == (SENTENCE * 20).split()


@pytest.mark.parametrize(
    "message,unavailable",
    [("no free channels", False), ("bad voice", True), (None, True)],
)
def test_full_and_unusable_servers_are_told_apart(
    monkeypatch: pytest.MonkeyPatch, message: str | None, unavailable: bool
):
    class Refusing(_Session):
        async def recv(self, decode: bool | None = None) -> bytes:
            if message is None:  # open, but it never says Ready
                await asyncio.Event().wait()
            return msgpack.packb({"type": "Error", "message": message})

    monkeypatch.setattr(moshi_provider, "_READY_TIMEOUT_S", 0.05)
    session = Refusing()

    async def connect(*_a: object, **_k: object) -> _Session:
        return session

    async def local(self: MoshiTTSProvider) -> object:
        from bawthub.tts.moshi_server import LOCAL

        return LOCAL

    async def no_mix(self: MoshiTTSProvider) -> None:
        return None

    async def awake() -> None:
        return None

    monkeypatch.setattr(
        "bawthub.tts.idle_sleep.get_tts_power",
        lambda: SimpleNamespace(ensure_awake=awake),
    )
    monkeypatch.setattr(moshi_provider, "saved_speed", lambda _voice: 1.0)
    monkeypatch.setattr(MoshiTTSProvider, "_mix_embedding", no_mix)
    monkeypatch.setattr(MoshiTTSProvider, "_server", local)
    monkeypatch.setattr(moshi_provider.websockets, "connect", connect)
    with pytest.raises(MissingServiceAtCapacity) as caught:
        asyncio.run(MoshiTTSProvider().start_up())
    assert isinstance(caught.value, MissingServiceUnavailable) is unavailable
    assert session.closed


def test_short_reply_stays_in_one_session(monkeypatch: pytest.MonkeyPatch):
    provider, sessions = _provider(monkeypatch)
    asyncio.run(_speak(provider, [SENTENCE, SENTENCE.strip(), "\n"]))
    assert len(sessions) == 1


def test_no_empty_session_after_the_last_sentence(monkeypatch: pytest.MonkeyPatch):
    provider, sessions = _provider(monkeypatch)
    asyncio.run(_speak(provider, [SENTENCE * 3, " \n"]))
    assert len(sessions) == 1


def test_break_points():
    # The sentence end may be split across two sends; a decimal is not one.
    assert session_break("done.", SESSION_MIN_CHARS, " Next") == 1
    assert session_break("done. ", SESSION_MIN_CHARS, "Next") == 0
    assert session_break("is 3.", SESSION_MIN_CHARS, "5 volts") is None
    assert session_break("done.", 40, " Next") is None
    # Text without sentence ends still breaks, between words.
    text = "word " * 200
    at = session_break("", 0, text)
    assert at is not None and at <= SESSION_MAX_CHARS and text[at - 1] == " "


@pytest.mark.parametrize("speed", [1.0, 1.5, 0.8])
@pytest.mark.parametrize("frame", [100, SAMPLE_RATE // 10])
def test_sessions_join_without_a_click(
    monkeypatch: pytest.MonkeyPatch, speed: float, frame: int
):
    # Moshi starts each session with a jump, and may stop off zero as well.
    class Stepping(_Session):
        async def send(self, payload: bytes) -> None:
            msg = msgpack.unpackb(payload)
            if msg["type"] == "Eos":
                self._out.put_nowait(None)
                return
            self.texts.append(msg["text"])
            for level in (0.0115, -0.005):
                for _ in range(SAMPLE_RATE // 5 // frame):
                    pcm = {"type": "Audio", "pcm": [level] * frame}
                    self._out.put_nowait(msgpack.packb(pcm))

    sessions: list[_Session] = []

    async def dial(self: MoshiTTSProvider) -> _Session:
        sessions.append(Stepping())
        return sessions[-1]

    monkeypatch.setattr(MoshiTTSProvider, "_dial", dial)
    provider = MoshiTTSProvider(paced=False, speed=speed)
    out = asyncio.run(_speak(provider, [SENTENCE * 9]))
    pcm = [s for m in out if isinstance(m, TTSAudioChunk) for s in m.pcm]
    assert len(sessions) > 2
    assert abs(pcm[0]) < 1e-3
    # The level falls inside each session and rises only where one starts,
    # which must be a glide.
    assert max(b - a for a, b in zip(pcm, pcm[1:], strict=False)) < 1e-3
    assert max(pcm) == pytest.approx(0.0115, abs=1e-3)
    seconds = 0.4 * len(sessions) / speed
    assert len(pcm) / SAMPLE_RATE == pytest.approx(seconds, rel=0.05)


def test_stop_while_the_next_session_waits_for_a_stream(
    monkeypatch: pytest.MonkeyPatch,
):
    provider, sessions = _provider(monkeypatch, busy=10**6)

    async def run() -> None:
        speaking = asyncio.create_task(_speak(provider, [SENTENCE * 10]))
        await asyncio.sleep(0.1)
        assert not speaking.done()
        await provider.shutdown()
        await asyncio.wait_for(speaking, 1)

    asyncio.run(run())
    assert len(sessions) == 1
