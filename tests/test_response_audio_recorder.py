"""TASK-1115: spoken replies are spooled and uploaded without touching playback."""

from __future__ import annotations

import asyncio
import json
import os
import time
from collections.abc import Callable
from pathlib import Path
from typing import Any, cast

import httpx
import pytest

from bawthub.tts import response_audio as ra
from bawthub.tts.base_provider import TTSWordTiming

pytestmark = pytest.mark.asyncio

retain = cast(Callable[..., None], vars(ra)["_retain"])


class FakeLlm:
    def __init__(
        self,
        *,
        reserve_status: int = 200,
        put_statuses: list[int] | None = None,
        lease: str | None = "L",
    ):
        self.calls: list[tuple[str, str, dict[str, Any]]] = []
        self.reserve_status = reserve_status
        self.put_statuses = list(put_statuses or [200])
        self.lease = lease
        self.reserved = asyncio.Event()

    async def send(self, method: str, path: str, **kw: Any) -> httpx.Response:
        self.calls.append((method, path, kw))
        req = httpx.Request(method, "http://llm" + path)
        if path == ra.BASE_PATH:
            await self.reserved.wait()
            return httpx.Response(
                self.reserve_status, json={"lease_token": self.lease}, request=req
            )
        if path.endswith("/audio"):
            return httpx.Response(
                self.put_statuses.pop(0) if self.put_statuses else 200,
                json={},
                request=req,
            )
        return httpx.Response(200, json={}, request=req)

    def kinds(self) -> list[str]:
        return [p.rsplit("/", 1)[-1] for _, p, _ in self.calls]


async def _no_sleep(_s: float) -> None:
    return None


def _recorder(llm: FakeLlm, turn: str = "t1") -> ra.ResponseRecorder:
    return ra.ResponseRecorder(
        turn_id=turn,
        bot_id="b",
        user_id="u",
        session_id="s",
        assistant_message_id="m1",
        send=llm.send,
        sleep=_no_sleep,
    )


@pytest.fixture(name="spool", autouse=True)
def spool_fixture(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Path:
    monkeypatch.setenv("BAWTHUB_RESPONSE_AUDIO_SPOOL", str(tmp_path))
    monkeypatch.setattr(ra, "_slots", asyncio.Semaphore(ra.MAX_CONCURRENT))
    return tmp_path


async def _drain() -> None:
    await ra.wait_idle()


async def test_audio_before_reservation_is_kept_and_uploaded_as_wav(spool: Path):
    llm = FakeLlm()
    rec = _recorder(llm)
    rec.begin()
    rec.append([0.5] * 240)  # arrives while the reservation is in flight
    llm.reserved.set()
    await asyncio.sleep(0)
    await asyncio.sleep(0)
    rec.append([-0.5] * 240)
    rec.finish(complete=True)
    await _drain()
    method, path, kw = llm.calls[-1]
    assert (method, path.endswith("/t1/audio")) == ("PUT", True)
    body = kw["content"]
    assert body[:4] == b"RIFF" and len(body) == 44 + 480 * 2
    assert kw["params"]["status"] == "finalized" and kw["params"]["duration_ms"] == 20
    assert llm.calls[0][2]["json"]["assistant_message_id"] == "m1"
    assert list(spool.iterdir()) == [], "spool removed after upload"


def _chunks(body: bytes) -> dict[bytes, bytes]:
    at, out = 12, dict[bytes, bytes]()
    while at < len(body):
        size = int.from_bytes(body[at + 4 : at + 8], "little")
        out[body[at : at + 4]] = body[at + 8 : at + 8 + size]
        at += 8 + size + size % 2
    return out


async def test_the_saved_file_says_when_each_word_is_said():
    """TASK-4196: also after a storage outage, and it is still a valid WAV."""
    llm = FakeLlm(put_statuses=[503] * ra.UPLOAD_ATTEMPTS)
    llm.reserved.set()
    rec = _recorder(llm)
    rec.begin()
    rec.word(TTSWordTiming(text="Héllo ", start_s=0, stop_s=0.4))
    rec.append([0.5] * 480)
    rec.word(TTSWordTiming(text="you", start_s=0.41234, stop_s=0.6, estimated=True))
    rec.finish(complete=True)
    await _drain()
    first = llm.calls[-1][2]["content"]
    await ra.retry_retained(llm.send, _no_sleep)
    again = llm.calls[-1][2]["content"]
    assert first == again
    assert int.from_bytes(first[4:8], "little") == len(first) - 8
    chunks = _chunks(first)
    assert len(chunks[b"data"]) == 960
    assert json.loads(chunks[b"bhwd"]) == [
        {"text": "Héllo ", "at": 0.0},
        {"text": "you", "at": 0.412, "estimated": True},
    ]


async def test_the_longest_recording_fits_the_upload_limit():
    limit = 10 * 60 * ra.SAMPLE_RATE * 2 + 1024
    assert 100 + ra.MAX_SAMPLES * 2 + ra.MAX_WORD_BYTES <= limit
    assert ra.words_chunk([{"text": "x" * ra.MAX_WORD_BYTES, "at": 0}]) == b""


async def test_stop_mid_turn_saves_partial():
    llm = FakeLlm()
    llm.reserved.set()
    rec = _recorder(llm)
    rec.begin()
    rec.append([0.1] * 2400)
    rec.finish(complete=False)
    await _drain()
    assert llm.calls[-1][2]["params"]["status"] == "partial"


async def test_cap_truncates_to_partial(monkeypatch: pytest.MonkeyPatch):
    monkeypatch.setattr(ra, "MAX_SAMPLES", 100)
    llm = FakeLlm()
    llm.reserved.set()
    rec = _recorder(llm)
    rec.begin()
    rec.append([0.1] * 80)
    rec.append([0.1] * 80)
    rec.finish(complete=True)
    await _drain()
    kw = llm.calls[-1][2]
    assert kw["params"]["status"] == "partial" and len(kw["content"]) == 44 + 200


async def test_storage_outage_keeps_bytes_and_retries_without_tts(spool: Path):
    llm = FakeLlm(put_statuses=[503, 503, 503])
    llm.reserved.set()
    rec = _recorder(llm)
    rec.begin()
    rec.append([0.1] * 10)
    rec.finish(complete=True)
    await _drain()
    assert llm.kinds() == ["reservations", "audio", "audio", "audio"], "not failed"
    assert sorted(p.suffix for p in spool.iterdir()) == [".json", ".pcm"]
    # Storage is back: the next successful upload re-sends the kept bytes.
    rec2 = _recorder(llm, "t2")
    rec2.begin()
    rec2.append([0.2] * 10)
    rec2.finish(complete=True)
    await _drain()
    puts = [(p, kw) for m, p, kw in llm.calls if m == "PUT"]
    assert puts[-1][0].endswith("/t1/audio") and puts[-2][0].endswith("/t2/audio")
    assert len(puts[-1][1]["content"]) == 44 + 20
    assert puts[-1][1]["params"]["lease_token"] == "L"
    assert list(spool.iterdir()) == []


async def test_retrying_sends_what_is_kept_and_drops_the_old(spool: Path):
    old = {
        "lease_token": "L",
        "status": "finalized",
        "owner_user_id": "u",
        "duration_ms": 1,
    }
    for name, age in (("turn-a", 10.0), ("turn-b", ra.RETAIN_MAX_AGE_S + 5)):
        (spool / f"{name}.pcm").write_bytes(b"\0\0" * 4)
        retain(spool / f"{name}.pcm", name, 4, old, [])
        meta = json.loads((spool / f"{name}.json").read_text())
        meta["at"] -= age
        (spool / f"{name}.json").write_text(json.dumps(meta))
    llm = FakeLlm()
    llm.reserved.set()
    await ra.retry_retained(llm.send, _no_sleep)
    kinds = [(m, p.rsplit("/", 2)[-2]) for m, p, _ in llm.calls if "/turn-" in p]
    assert ("PUT", "turn-a") in kinds and ("POST", "turn-b") in kinds
    assert ("PUT", "turn-b") not in kinds
    assert list(spool.iterdir()) == []


async def test_kept_audio_is_retried_without_anyone_speaking(
    monkeypatch: pytest.MonkeyPatch,
):
    tries: list[float] = []

    async def retry() -> None:
        tries.append(0)
        raise OSError("one failure doesn't end it")

    async def sleep(seconds: float) -> None:
        tries.append(seconds)
        if len(tries) == 4:
            raise asyncio.CancelledError

    monkeypatch.setattr(ra, "retry_retained", retry)
    monkeypatch.setattr(ra.asyncio, "sleep", sleep)
    with pytest.raises(asyncio.CancelledError):
        await ra.retry_forever()
    assert tries == [0, ra.RETRY_EVERY_S] * 2


async def test_wait_idle_does_not_spin_on_finished_tasks():
    async def noop() -> None:
        return None

    task = asyncio.ensure_future(noop())
    background = cast(set[asyncio.Task[None]], vars(ra)["_background"])
    background.add(task)
    task.add_done_callback(background.discard)
    await task  # done, but the discard callback has not run yet
    await asyncio.wait_for(ra.wait_idle(), 1.0)


async def test_cap_stops_live_speech_with_explicit_limit(
    monkeypatch: pytest.MonkeyPatch,
):
    from unittest.mock import AsyncMock

    from bawthub.tts import chat_turn
    from bawthub.tts.base_provider import TTSAudioChunk

    monkeypatch.setattr(ra, "MAX_SAMPLES", 100)
    llm = FakeLlm()
    llm.reserved.set()

    class Session:
        produced = 0

        async def __aenter__(self):
            return self

        async def __aexit__(self, *_):
            return None

        def new_session(self, **_):
            return self

        async def send(self, _text: str) -> None:
            return None

        async def __aiter__(self):
            for _ in range(3):
                self.produced += 1
                yield TTSAudioChunk(pcm=[0.1] * 80, sample_rate=24000)

    class Opus:
        samples = 0

        def append_pcm(self, pcm: Any) -> bytes:
            self.samples += len(pcm)
            return b"encoded"

    session: Any = Session()
    opus: Any = Opus()
    websocket = AsyncMock()
    rec = _recorder(llm, "t-cap")
    synth = chat_turn.TurnSynth(
        websocket=websocket,
        send_lock=asyncio.Lock(),
        turn_id="t-cap",
        template=session,
        engine_voice="v",
        opus_writer=opus,
        seq_box=[0],
        recorder=rec,
    )
    await synth.start()
    await synth.feed("A reply long enough to be spoken straight away.")
    await vars(synth)["_drain_task"]
    await _drain()
    assert session.produced == 2, "synthesis stopped at the limit"
    assert opus.samples == 100 + chat_turn.SAMPLES_PER_FRAME  # kept prefix + tail flush
    events = [json.loads(c.args[0]) for c in websocket.send_text.call_args_list]
    assert events[-1] == {
        "type": "done",
        "turn_id": "t-cap",
        "truncated": True,
        "reason": "length_limit",
    }
    put = next(kw for m, _, kw in llm.calls if m == "PUT")
    assert put["params"]["status"] == "partial" and len(put["content"]) == 44 + 200


async def test_deleted_reply_is_not_retried():
    llm = FakeLlm(put_statuses=[410])
    llm.reserved.set()
    rec = _recorder(llm)
    rec.begin()
    rec.append([0.1] * 10)
    rec.finish(complete=True)
    await _drain()
    assert llm.kinds() == ["reservations", "audio"]


async def test_reservation_failure_records_nothing():
    llm = FakeLlm(reserve_status=503)
    llm.reserved.set()
    rec = _recorder(llm)
    rec.begin()
    rec.append([0.1] * 10)
    rec.finish(complete=True)
    await _drain()
    assert llm.kinds() == ["reservations"]


async def test_concurrency_cap_skips_extra_turns(monkeypatch: pytest.MonkeyPatch):
    monkeypatch.setattr(ra, "_slots", asyncio.Semaphore(1))
    llm = FakeLlm()
    first, second = _recorder(llm, "t1"), _recorder(llm, "t2")
    first.begin()
    await asyncio.sleep(0)
    second.begin()
    await asyncio.sleep(0)
    llm.reserved.set()
    second.append([0.1] * 10)
    second.finish(complete=True)
    first.append([0.1] * 10)
    first.finish(complete=True)
    await _drain()
    assert [p for _, p, _ in llm.calls if p.endswith("/audio")] == [
        f"{ra.BASE_PATH}/t1/audio"
    ]


async def test_retention_bound_holds_during_a_long_outage(spool: Path):
    llm = FakeLlm(put_statuses=[503] * 100)
    llm.reserved.set()
    for i in range(ra.MAX_RETAINED + 2):
        rec = _recorder(llm, f"o{i}")
        rec.begin()
        rec.append([0.1] * 10)
        rec.finish(complete=True)
        await _drain()
    assert len(list(spool.glob("*.pcm"))) == ra.MAX_RETAINED
    assert len(list(spool.glob("*.json"))) == ra.MAX_RETAINED
    failed = [p for _m, p, _ in llm.calls if p.endswith("/fail")]
    assert len(failed) == 2
    await ra.retry_retained(llm.send, _no_sleep)  # still down: bound holds
    assert len(list(spool.glob("*.pcm"))) == ra.MAX_RETAINED


async def test_audio_orphaned_by_a_crash_is_swept_once_old(spool: Path):
    llm = FakeLlm()
    llm.reserved.set()
    old = time.time() - ra.RETAIN_MAX_AGE_S - 5
    for name in ("turn-old", "turn-live"):
        (spool / f"{name}.pcm").write_bytes(b"\0" * 8)
    os.utime(spool / "turn-old.pcm", (old, old))
    await ra.retry_retained(llm.send, _no_sleep)
    assert [p.name for p in spool.iterdir()] == ["turn-live.pcm"]
