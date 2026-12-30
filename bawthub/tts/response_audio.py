"""Record spoken chat replies for replay (TASK-1115).

One :class:`ResponseRecorder` per Speak-responses turn captures the
provider's PCM at the ``TTSAudioChunk`` boundary (before Opus encoding),
spools it to local disk as PCM16 and, when the turn ends, uploads a WAV to
llm-bawt's ``/v1/media/response-audio`` reservation for that turn.

Persistence never affects playback: every failure is logged and reported to
llm-bawt as ``failed`` ("audio not saved"), and audio is never re-synthesized.
Call audio and cached notice phrases do not pass through here.
"""

from __future__ import annotations

import asyncio
import contextlib
import json
import logging
import os
import struct
import tempfile
import time
from pathlib import Path
from typing import Any, Awaitable, Callable

import httpx
import numpy as np

from bawthub.connections import service_headers
from bawthub.constants import LLM_SERVER, SAMPLE_RATE
from bawthub.llm_client import client
from bawthub.tts.base_provider import TTSWordTiming, word_fields

logger = logging.getLogger(__name__)

#: Hard cap: 10 minutes of mono PCM16, less the room the word times take in
#: the same upload. Audio beyond it is dropped (partial).
MAX_SAMPLES = (10 * 60 - 2) * SAMPLE_RATE
#: Those 2 seconds in bytes. 10 minutes of speech needs about a third of it.
MAX_WORD_BYTES = 2 * SAMPLE_RATE * 2
#: The WAV chunk naming when each word is said (TASK-4196). Players skip it;
#: the chat reads it to start a saved reply at a tapped sentence.
WORDS_CHUNK = b"bhwd"
#: Concurrent spooled turns per process; extra turns are not recorded.
MAX_CONCURRENT = 4
UPLOAD_ATTEMPTS = 3
UPLOAD_BACKOFF_S = (1.0, 4.0)
HTTP_TIMEOUT_S = 30.0
#: Spools kept after upload retries run out, for a persistence-only retry
#: (no re-synthesis). Beyond either bound the oldest is marked failed.
MAX_RETAINED = 8
RETAIN_MAX_AGE_S = 24 * 3600
BASE_PATH = "/v1/media/response-audio/reservations"

_slots = asyncio.Semaphore(MAX_CONCURRENT)
_background: set[asyncio.Task] = set()
_swept_at_start = False


async def wait_idle() -> None:
    """Wait for every background upload (tests and graceful shutdown)."""
    while True:
        pending = [t for t in _background if not t.done()]
        for t in list(_background):
            if t.done():
                _background.discard(t)
        if not pending:
            return
        await asyncio.gather(*pending, return_exceptions=True)


Sender = Callable[..., Awaitable[httpx.Response]]


def spool_dir() -> Path:
    root = Path(
        os.environ.get("BAWTHUB_RESPONSE_AUDIO_SPOOL")
        or Path(tempfile.gettempdir()) / "bawthub-response-audio"
    )
    root.mkdir(parents=True, exist_ok=True)
    return root


def words_chunk(words: list[dict[str, Any]]) -> bytes:
    """The word times as a WAV chunk, or nothing when there are none."""
    if not words:
        return b""
    body = json.dumps(words, ensure_ascii=False, separators=(",", ":")).encode()
    body += b" " * (len(body) % 2)
    if len(body) > MAX_WORD_BYTES:
        return b""
    return WORDS_CHUNK + struct.pack("<I", len(body)) + body


def wav_header(n_samples: int, rate: int = SAMPLE_RATE, extra: bytes = b"") -> bytes:
    data = n_samples * 2
    return (
        b"RIFF"
        + struct.pack("<I", 36 + len(extra) + data)
        + b"WAVEfmt "
        + struct.pack("<IHHIIHH", 16, 1, 1, rate, rate * 2, 2, 16)
        + extra
        + b"data"
        + struct.pack("<I", data)
    )


def to_pcm16(pcm: Any) -> bytes:
    arr = np.clip(np.asarray(pcm, dtype=np.float32), -1.0, 1.0)
    return (arr * 32767.0).astype("<i2").tobytes()


async def _default_send(method: str, path: str, **kwargs: Any) -> httpx.Response:
    headers = service_headers() | (kwargs.pop("headers", None) or {})
    async with client(HTTP_TIMEOUT_S) as http:
        return await http.request(
            method, f"{LLM_SERVER}{path}", headers=headers, **kwargs
        )


class ResponseRecorder:
    """Spool one turn's PCM and hand it to llm-bawt when the turn ends."""

    def __init__(
        self,
        *,
        turn_id: str,
        bot_id: str,
        user_id: str,
        session_id: str | None,
        assistant_message_id: str | None,
        send: Sender = _default_send,
        sleep: Callable[[float], Awaitable[None]] = asyncio.sleep,
    ) -> None:
        self.turn_id = turn_id
        self._reserve_body = {
            "turn_id": turn_id,
            "bot_id": bot_id,
            "owner_user_id": user_id,
            "session_id": session_id,
            "assistant_message_id": assistant_message_id,
        }
        self._owner = user_id
        self._send = send
        self._sleep = sleep
        self._lease: str | None = None
        self._file = None
        self._path: Path | None = None
        self._samples = 0
        self._words: list[dict[str, Any]] = []
        self.truncated = False
        self._slot = False
        self._closed = False
        # Audio that arrives while the reservation is in flight; never
        # delays playback. ``None`` once the spool is open or recording is off.
        self._pending: list[bytes] | None = []
        self._start_task: asyncio.Task | None = None

    @property
    def active(self) -> bool:
        return self._file is not None

    def begin(self) -> None:
        """Reserve in the background; audio buffers meanwhile."""
        global _swept_at_start
        if not _swept_at_start:
            # Pick up spools retained before a restart (no timers).
            _swept_at_start = True
            sweep = asyncio.create_task(retry_retained(self._send, self._sleep))
            _background.add(sweep)
            sweep.add_done_callback(_background.discard)
        if self._start_task is None:
            self._start_task = asyncio.create_task(
                self.start(), name=f"response_audio.start.{self.turn_id}"
            )

    async def start(self) -> None:
        """Reserve the turn and open a spool. Nonfatal: on any failure, record nothing."""
        if _slots.locked():
            self._pending = None
            logger.info(
                "response_audio: %s not recorded, %d turns already spooling",
                self.turn_id,
                MAX_CONCURRENT,
            )
            return
        await _slots.acquire()
        self._slot = True
        try:
            resp = await self._send("POST", BASE_PATH, json=self._reserve_body)
            resp.raise_for_status()
            self._lease = resp.json().get("lease_token")
            if not self._lease:
                raise RuntimeError("reservation is held elsewhere or finished")
            fd, name = tempfile.mkstemp(prefix="turn-", suffix=".pcm", dir=spool_dir())
            self._path = Path(name)
            self._file = os.fdopen(fd, "wb")
            pending, self._pending = self._pending or [], None
            for data in pending:
                self._file.write(data)
        except Exception as exc:
            logger.warning("response_audio: not recording %s: %s", self.turn_id, exc)
            self._pending = None
            self._abandon_spool()
            self._release()

    def room(self) -> int:
        """Samples the replay can still hold. The driver stops speaking at 0,
        so live speech never runs past what is kept (10-minute limit)."""
        return max(0, MAX_SAMPLES - self._samples)

    def word(self, word: TTSWordTiming) -> None:
        """Keep when a word is said, on the recording's own clock."""
        if not self._closed and not self.truncated:
            self._words.append(word_fields(word))

    def append(self, pcm: Any) -> None:
        if self._closed or self.truncated:
            return
        n = len(pcm)
        keep = min(n, self.room())
        if keep < n:
            self.truncated = True
        # The cap counts even when not recording, so the limit is the same
        # whether or not storage is up.
        recording = not (self._file is None and self._pending is None)
        self._samples += keep
        if not recording or keep == 0:
            return
        data = to_pcm16(pcm[:keep])
        if self._file is None:
            assert self._pending is not None
            self._pending.append(data)
            return
        try:
            self._file.write(data)
        except OSError as exc:
            logger.warning(
                "response_audio: spool write failed for %s: %s", self.turn_id, exc
            )
            self._abandon_spool()

    def finish(self, *, complete: bool) -> None:
        """End the turn; upload runs in the background so playback never waits."""
        if self._closed:
            return
        self._closed = True
        task = asyncio.create_task(
            self._finalize(complete), name=f"response_audio.{self.turn_id}"
        )
        _background.add(task)
        task.add_done_callback(_background.discard)

    async def _finalize(self, complete: bool) -> None:
        try:
            if self._start_task is not None:
                await self._start_task
            if self._lease is None:
                return
            if self._file is None or self._samples == 0:
                await self._fail(
                    "no audio produced" if self._file is not None else "audio not saved"
                )
                return
            self._file.close()
            self._file = None
            status = "finalized" if complete and not self.truncated else "partial"
            assert self._path is not None
            params = {
                "lease_token": self._lease,
                "status": status,
                "owner_user_id": self._owner,
                "duration_ms": self._samples * 1000 // SAMPLE_RATE,
            }
            outcome = await _upload(
                self._send,
                self._sleep,
                self.turn_id,
                self._path,
                self._samples,
                params,
                self._words,
            )
            if outcome == "retry":
                # Storage is down: keep the bytes for a persistence-only retry.
                _retain(self._path, self.turn_id, self._samples, params, self._words)
                self._path = None
                await _prune_retained(self._send)
            elif outcome == "rejected":
                await self._fail("audio not saved")
            elif outcome == "ok":
                await retry_retained(self._send, self._sleep)
        except Exception as exc:  # never escape a background task
            logger.warning(
                "response_audio: finalize error for %s: %s", self.turn_id, exc
            )
        finally:
            self._abandon_spool()
            self._release()

    async def _fail(self, reason: str) -> None:
        await _mark_failed(self._send, self.turn_id, self._lease, reason)

    def _abandon_spool(self) -> None:
        if self._file is not None:
            try:
                self._file.close()
            except OSError:
                pass
            self._file = None
        if self._path is not None:
            try:
                self._path.unlink(missing_ok=True)
            except OSError:
                pass

    def _release(self) -> None:
        if self._slot:
            self._slot = False
            _slots.release()


async def _mark_failed(
    send: Sender, turn_id: str, lease: str | None, reason: str
) -> None:
    try:
        await send(
            "POST",
            f"{BASE_PATH}/{turn_id}/fail",
            json={"lease_token": lease, "error": reason},
        )
    except Exception as exc:
        logger.warning("response_audio: could not mark %s failed: %s", turn_id, exc)


async def _upload(
    send: Sender,
    sleep: Callable[[float], Awaitable[None]],
    turn_id: str,
    path: Path,
    samples: int,
    params: dict[str, Any],
    words: list[dict[str, Any]],
) -> str:
    """Upload a spooled turn: ``ok``, ``gone`` (reply deleted), ``rejected``
    (permanent 4xx) or ``retry`` (storage unavailable after all attempts)."""
    header = wav_header(samples, extra=words_chunk(words))
    body = header + await asyncio.to_thread(path.read_bytes)
    for attempt in range(UPLOAD_ATTEMPTS):
        try:
            resp = await send(
                "PUT",
                f"{BASE_PATH}/{turn_id}/audio",
                params=params,
                content=body,
                headers={"Content-Type": "audio/wav"},
            )
            if resp.status_code == 410:
                return "gone"
            if resp.status_code < 300:
                return "ok"
            if resp.status_code < 500:
                logger.warning(
                    "response_audio: upload of %s rejected: HTTP %s",
                    turn_id,
                    resp.status_code,
                )
                return "rejected"
            err: Exception = RuntimeError(f"HTTP {resp.status_code}")
        except Exception as exc:
            err = exc
        if attempt + 1 < UPLOAD_ATTEMPTS:
            await sleep(UPLOAD_BACKOFF_S[min(attempt, len(UPLOAD_BACKOFF_S) - 1)])
        else:
            logger.warning("response_audio: upload of %s deferred: %s", turn_id, err)
    return "retry"


def _retain(
    path: Path,
    turn_id: str,
    samples: int,
    params: dict[str, Any],
    words: list[dict[str, Any]],
) -> None:
    meta = {
        "turn_id": turn_id,
        "samples": samples,
        "params": params,
        "words": words,
        "at": time.time(),
    }
    path.with_suffix(".json").write_text(json.dumps(meta))


def _retained() -> list[tuple[float, Path, dict[str, Any]]]:
    """Retained spools, newest first; unreadable sidecars are dropped."""
    entries: list[tuple[float, Path, dict[str, Any]]] = []
    try:
        metas = list(spool_dir().glob("turn-*.json"))
    except OSError:
        return entries
    for m in metas:
        try:
            meta = json.loads(m.read_text())
            entries.append((float(meta["at"]), m, meta))
        except (OSError, ValueError, KeyError, TypeError):
            m.unlink(missing_ok=True)
            m.with_suffix(".pcm").unlink(missing_ok=True)
    entries.sort(key=lambda e: e[0], reverse=True)
    return entries


async def _prune_retained(send: Sender) -> list[tuple[float, Path, dict[str, Any]]]:
    """Enforce the count/age bound regardless of storage health. Evicted
    reservations are marked failed (best effort). Returns the kept entries."""
    now = time.time()
    # Audio a crash left half-written has no sidecar to find it by.
    for pcm in spool_dir().glob("turn-*.pcm"):
        with contextlib.suppress(OSError):
            if (
                not pcm.with_suffix(".json").exists()
                and now - pcm.stat().st_mtime > RETAIN_MAX_AGE_S
            ):
                pcm.unlink()
    kept: list[tuple[float, Path, dict[str, Any]]] = []
    for at, m, meta in _retained():
        pcm = m.with_suffix(".pcm")
        if len(kept) < MAX_RETAINED and now - at <= RETAIN_MAX_AGE_S and pcm.exists():
            kept.append((at, m, meta))
            continue
        await _mark_failed(
            send, meta["turn_id"], meta["params"].get("lease_token"), "audio not saved"
        )
        pcm.unlink(missing_ok=True)
        m.unlink(missing_ok=True)
    return kept


_retry_lock = asyncio.Lock()


async def retry_retained(
    send: Sender = _default_send,
    sleep: Callable[[float], Awaitable[None]] = asyncio.sleep,
) -> None:
    """Re-upload spools kept after storage outages, from the saved bytes only.

    Runs after the next successful upload and at driver start, never on a
    timer. Spools past ``RETAIN_MAX_AGE_S`` or beyond ``MAX_RETAINED`` are
    marked failed and deleted.
    """
    if _retry_lock.locked():
        return
    async with _retry_lock:
        for _at, m, meta in await _prune_retained(send):
            pcm = m.with_suffix(".pcm")
            params = meta["params"]
            turn_id = meta["turn_id"]
            outcome = await _upload(
                send,
                sleep,
                turn_id,
                pcm,
                int(meta["samples"]),
                params,
                meta.get("words") or [],
            )
            if outcome == "retry":
                return  # still down; the rest stay within bounds for next time
            if outcome == "rejected":
                await _mark_failed(
                    send, turn_id, params.get("lease_token"), "audio not saved"
                )
            pcm.unlink(missing_ok=True)
            m.unlink(missing_ok=True)
