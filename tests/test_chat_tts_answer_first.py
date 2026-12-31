"""TASK-4131: what the user's message does to the replies read aloud."""
# pyright: reportPrivateUsage=false

import asyncio
import contextlib
import json
from typing import Any
from unittest.mock import AsyncMock

import pytest
import pytest_asyncio

from bawthub.tts import chat_tts_driver as driver
from bawthub.tts.base_provider import TTSAudioChunk, TTSWordTiming
from bawthub.tts.opus_output import OpusOutput

REPORT = "The build is done. Two tests failed on the way. I fixed both of them."
ANSWER = "Yes, it is safe to ship this one now."


class Voice:
    """Says its text word by word, 0.1 s each, up to ``limit`` words until let go."""

    def __init__(self, limit: int | None = None) -> None:
        self.limit = limit
        self.sent = ""
        self.go = asyncio.Event()
        self.eos = asyncio.Event()

    async def __aenter__(self) -> "Voice":
        return self

    async def __aexit__(self, *_: object) -> None:
        return None

    async def send(self, text: str) -> None:
        self.sent += text

    async def send_eos(self) -> None:
        self.eos.set()

    async def __aiter__(self):
        await self.eos.wait()
        for index, word in enumerate(self.sent.split()):
            if index == self.limit:
                await self.go.wait()
            yield TTSAudioChunk(pcm=[0.1] * 2400, sample_rate=24000)
            yield TTSWordTiming(
                text=word, start_s=index / 10, stop_s=(index + 1) / 10 - 0.01
            )


class Page:
    """One page's connection, fed through the real event loop."""

    def __init__(self, monkeypatch: pytest.MonkeyPatch, voices: list[Voice]) -> None:
        self.voices = voices
        self.lines: asyncio.Queue[str] = asyncio.Queue()
        remaining = iter(voices)

        class Template:
            def new_session(self, **_: object) -> Voice:
                return next(remaining)

        page = self

        class Stream:
            async def __aenter__(self):
                return self

            async def __aexit__(self, *_: object) -> None:
                return None

            def raise_for_status(self) -> None:
                return None

            async def aiter_lines(self):
                while True:
                    yield await page.lines.get()

        class Client:
            def __init__(self, *_: object) -> None:
                pass

            async def __aenter__(self):
                return self

            async def __aexit__(self, *_: object) -> None:
                return None

            def stream(self, *_: object, **__: object) -> Stream:
                return Stream()

        monkeypatch.setattr(driver, "client", Client)
        self.conn = driver.Connection(
            websocket=AsyncMock(),
            template=Template(),  # type: ignore[arg-type]
            engine_voice="melina",
            opus_writer=OpusOutput(),
            bot_id="bot",
            user_id="user",
        )
        self.task = asyncio.create_task(
            driver._sse_loop(self.conn, voice="melina", chat_gain=1.0)
        )

    def event(self, **event: Any) -> None:
        for line in ("event: event", f"data: {json.dumps(event)}", ""):
            self.lines.put_nowait(line)

    def message(self, message_id: str, status: str) -> None:
        """Where the user's own message is on its way to a turn."""
        self.event(
            _type="inter_bot_delivery",
            ordinary_chat=True,
            user_message_id=message_id,
            status=status,
        )

    def turn(
        self, turn_id: str, text: str, *, by: str, ts: float, sent: str = ""
    ) -> None:
        self.event(
            _type="turn_start",
            turn_id=turn_id,
            trigger_message_id=sent or f"to-{turn_id}",
            ts=ts,
            trigger_sent_at=ts - 5,
            tts_scrubbed=True,
            author={"entity_type": by, "entity_id": "x"},
        )
        self.event(_type="tts_delta", turn_id=turn_id, delta=text, tts_offset=0)
        self.event(_type="turn_complete", turn_id=turn_id, status="ok", tts_text=text)

    @property
    def frames(self) -> list[dict]:
        return [
            json.loads(call.args[0])
            for call in self.conn.websocket.send_text.call_args_list  # type: ignore[attr-defined]
        ]

    def spoken(self) -> list[str]:
        return [f["turn_id"] for f in self.frames if f["type"] == "turn_start"]

    def words(self, turn_id: str) -> int:
        return sum(f["type"] == "word" and f["turn_id"] == turn_id for f in self.frames)

    async def until(self, check: Any) -> None:
        async def wait() -> None:
            while not check():
                await asyncio.sleep(0.005)

        await asyncio.wait_for(wait(), 3)

    async def finished(self, turn_id: str) -> None:
        await self.until(
            lambda: any(
                f["type"] == "done" and f["turn_id"] == turn_id for f in self.frames
            )
        )


@pytest_asyncio.fixture
async def open_page(monkeypatch: pytest.MonkeyPatch):
    pages: list[Page] = []

    async def no_standin(template: Any, voice: str) -> tuple[Any, str]:
        return template, voice

    monkeypatch.setattr(driver, "reply_voice", no_standin)
    monkeypatch.setattr(driver, "ResponseRecorder", lambda **_: None)

    def make(*voices: Voice) -> Page:
        pages.append(Page(monkeypatch, list(voices)))
        return pages[-1]

    yield make
    for page in pages:
        page.task.cancel()
        with contextlib.suppress(asyncio.CancelledError):
            await page.task
        await page.conn.cancel_current()


@pytest.mark.asyncio
async def test_a_report_the_users_message_cuts_off_is_not_read_again(open_page: Any):
    report, answer = Voice(limit=6), Voice()
    page = open_page(report, answer)
    page.turn("report", REPORT, by="bot", ts=100)
    await page.until(lambda: page.words("report") == 6)
    page.message("ask", "QUEUED")
    page.turn("answer", ANSWER, by="user", ts=101, sent="ask")
    await page.finished("answer")
    await asyncio.sleep(0.05)
    assert page.spoken() == ["report", "answer"]
    assert page.words("report") == 6
    assert answer.sent == ANSWER


@pytest.mark.asyncio
async def test_a_message_sent_before_the_report_is_answered_first(open_page: Any):
    answer, report = Voice(), Voice()
    page = open_page(answer, report)
    page.message("ask", "QUEUED")
    page.turn("report", REPORT, by="bot", ts=100)
    await asyncio.sleep(0.05)
    assert page.spoken() == []  # the report is written, and waits
    page.message("ask", "DISPATCHING")
    page.turn("answer", ANSWER, by="user", ts=101, sent="ask")
    await page.finished("report")
    assert page.spoken() == ["answer", "report"]
    assert (answer.sent, report.sent) == (ANSWER, REPORT)


@pytest.mark.asyncio
async def test_a_report_with_no_sound_yet_stays_text_once_they_send(open_page: Any):
    """TASK-4930: it was written before their message, so it isn't read after it."""
    page = open_page(Voice(limit=0), Voice(), Voice())
    page.turn("report", REPORT, by="bot", ts=100)
    await page.until(lambda: page.spoken() == ["report"])
    page.message("ask", "QUEUED")
    page.turn("answer", ANSWER, by="user", ts=101, sent="ask")
    await page.finished("answer")
    await asyncio.sleep(0.05)
    assert page.spoken() == ["report", "answer"]
    assert page.voices[1].sent == ANSWER


@pytest.mark.asyncio
async def test_a_message_into_a_running_turn_is_read_from_there_on(open_page: Any):
    """TASK-4930: lines from before it are dropped, lines from after it are read."""
    before, after = Voice(limit=0), Voice()
    page = open_page(before, after)
    page.event(
        _type="turn_start",
        turn_id="work",
        trigger_message_id="first",
        ts=100,
        tts_scrubbed=True,
        author={"entity_type": "user", "entity_id": "x"},
    )
    page.event(_type="tts_delta", turn_id="work", delta="Looking. ", tts_offset=0)
    await page.until(lambda: before.sent != "")
    page.event(
        _type="steer_message",
        turn_id="work",
        message_id="steer",
        author={"entity_type": "user", "entity_id": "x"},
    )
    page.event(_type="tts_delta", turn_id="work", delta="Found it.", tts_offset=9)
    page.event(
        _type="turn_complete",
        turn_id="work",
        status="ok",
        tts_text="Looking. Found it.",
    )
    await page.finished("work")
    assert page.words("work") == 2
    assert after.sent == "Found it."
    assert sum(f["type"] == "cut" for f in page.frames) == 2  # one a message


@pytest.mark.asyncio
async def test_a_turn_still_queued_when_they_send_is_read_from_there_on(open_page: Any):
    """TASK-4930: its start was from before their message, its text from after."""
    after = Voice()
    page = open_page(Voice(limit=4), after)
    page.turn("report", REPORT, by="bot", ts=100)
    await page.until(lambda: page.words("report") == 4)
    page.event(
        _type="turn_start",
        turn_id="work",
        trigger_message_id="first",
        ts=101,
        tts_scrubbed=True,
        author={"entity_type": "bot", "entity_id": "x"},
    )
    page.event(_type="tts_delta", turn_id="work", delta="Looking. ", tts_offset=0)
    await asyncio.sleep(0.02)
    assert page.spoken() == ["report"]  # the start waits behind it
    page.event(
        _type="steer_message",
        turn_id="work",
        message_id="steer",
        author={"entity_type": "user", "entity_id": "x"},
    )
    page.event(_type="tts_delta", turn_id="work", delta="Found it.", tts_offset=9)
    page.event(
        _type="turn_complete",
        turn_id="work",
        status="ok",
        tts_text="Looking. Found it.",
    )
    await page.finished("work")
    assert after.sent == "Found it."


@pytest.mark.asyncio
async def test_reports_wait_for_each_other_in_order(open_page: Any):
    page = open_page(Voice(limit=4), Voice(), Voice(), Voice())
    page.turn("report", REPORT, by="bot", ts=100)
    await page.until(lambda: page.words("report") == 4)
    page.turn("news", "Another bot has finished its work too.", by="bot", ts=101)
    page.turn("more", "And one more bot is done now as well.", by="bot", ts=102)
    await asyncio.sleep(0.02)
    assert page.spoken() == ["report"]  # nothing cuts it off
    page.voices[0].go.set()
    await page.finished("more")
    assert page.spoken() == ["report", "news", "more"]


@pytest.mark.asyncio
async def test_a_report_waiting_its_turn_stays_text_once_they_send(open_page: Any):
    page = open_page(Voice(limit=4), Voice(), Voice())
    page.turn("report", REPORT, by="bot", ts=100)
    await page.until(lambda: page.words("report") == 4)
    page.turn("news", "Another bot has finished its work too.", by="bot", ts=101)
    await asyncio.sleep(0.02)
    page.turn("answer", ANSWER, by="user", ts=106)
    page.turn("later", "This one came after your message.", by="bot", ts=107)
    await page.finished("later")
    assert page.spoken() == ["report", "answer", "later"]


@pytest.mark.asyncio
@pytest.mark.parametrize("status", ["CANCELLED", "FAILED", "STEERING"])
async def test_a_message_that_gets_no_turn_lets_the_report_speak(
    open_page: Any, status: str
):
    report = Voice()
    page = open_page(report)
    page.message("ask", "QUEUED")
    page.turn("report", REPORT, by="bot", ts=100)
    await asyncio.sleep(0.05)
    assert page.spoken() == []
    page.message("ask", status)
    await page.finished("report")
    assert report.sent == REPORT


@pytest.mark.asyncio
async def test_a_waiting_report_that_is_cancelled_is_withdrawn(open_page: Any):
    page = open_page(Voice())
    page.message("ask", "QUEUED")
    page.event(_type="turn_start", turn_id="report", author={"entity_type": "bot"})
    page.event(_type="turn_complete", turn_id="report", status="cancelled")
    page.turn("answer", ANSWER, by="user", ts=101, sent="ask")
    await page.finished("answer")
    await asyncio.sleep(0.05)
    assert page.spoken() == ["answer"]
    assert {"type": "turn_pending_end", "turn_id": "report"} in page.frames


@pytest.mark.asyncio
async def test_a_command_without_a_spoken_answer_stops_an_unheard_report(
    open_page: Any,
):
    page = open_page(Voice(limit=0))
    page.turn("report", REPORT, by="bot", ts=100)
    await page.until(lambda: page.spoken() == ["report"])
    page.event(
        _type="turn_start", turn_id="new", speak=False, author={"entity_type": "user"}
    )
    await page.until(lambda: {"type": "cut"} in page.frames)
    await asyncio.sleep(0.05)
    assert page.spoken() == ["report"]
