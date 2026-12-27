"""OpenAI's GPT-Live models as a call's voice (TASK-4246).

https://developers.openai.com/api/docs/guides/live-conversations
"""

from __future__ import annotations

import asyncio
import base64
import json
import logging
import uuid
from collections.abc import AsyncIterator
from typing import Any

import numpy as np
import websockets

from bawthub.connections import connections, require_field
from bawthub.constants import SAMPLE_RATE
from bawthub.live_voice.provider import (
    HeardText,
    LiveEvent,
    SpokenAudio,
    SpokenText,
    Usage,
    WorkRequested,
)

logger = logging.getLogger(__name__)

URL = "wss://api.openai.com/v1/live/sessions"
VOICE = "marin"
OPEN_TIMEOUT_SEC = 10.0
CLOSE_TIMEOUT_SEC = 4.0
# One append takes 500 tokens; prose runs about 4 characters to a token.
PIECE_CHARS = 1500


async def api_key() -> str:
    conn = await asyncio.to_thread(connections.get, "provider/openai-api")
    if conn is None:
        raise RuntimeError("OpenAI API is not connected")
    return require_field("provider/openai-api", conn, "secret", "api_key")


def pieces(text: str) -> list[str]:
    """``text`` cut into appendable pieces, at a sentence or word where it can."""
    out = []
    text = text.strip()
    while len(text) > PIECE_CHARS:
        cut = max(text.rfind(mark, 0, PIECE_CHARS) for mark in (". ", "\n", "? ", "! "))
        if cut < PIECE_CHARS // 2:
            cut = text.rfind(" ", 0, PIECE_CHARS)
        cut = PIECE_CHARS if cut <= 0 else cut + 1
        out.append(text[:cut].strip())
        text = text[cut:].strip()
    return [*out, text] if text else out


class OpenAILive:
    def __init__(
        self, *, model: str, instructions: str, history: list[dict[str, str]]
    ) -> None:
        self._session = {
            "model": model,
            "instructions": instructions,
            "audio": {
                "format": {"type": "audio/pcm", "rate": SAMPLE_RATE},
                "output": {"voice": VOICE},
            },
            "delegation": {"type": "client"},
            # Waits longest before it takes a pause for the end of a turn. Needs
            # the prompt's words on pauses too: alone it changed little (TASK-4340).
            "speech_eagerness": "low",
            "input": [
                {
                    "type": "message",
                    "role": line["role"],
                    "content": [
                        {
                            "type": "output_text"
                            if line["role"] == "assistant"
                            else "input_text",
                            "text": line["content"],
                        }
                    ],
                }
                for line in history
            ],
        }
        self._ws: Any = None
        self._ended = asyncio.Event()

    async def open(self) -> None:
        key = await api_key()
        async with asyncio.timeout(OPEN_TIMEOUT_SEC):
            self._ws = await websockets.connect(
                URL,
                additional_headers={"Authorization": f"Bearer {key}"},
                max_size=None,
            )
            try:
                await self._send("session.start", session=self._session)
                async for raw in self._ws:
                    event = json.loads(raw)
                    if event["type"] == "session.started":
                        return
                    if event["type"] == "error":
                        raise RuntimeError(_error_text(event))
                raise RuntimeError("the session closed before it started")
            except BaseException:
                await self._ws.close()
                raise

    async def _send(self, kind: str, **fields: Any) -> None:
        await self._ws.send(json.dumps({"type": kind, **fields}))

    async def send_audio(self, pcm: np.ndarray) -> None:
        data = (np.clip(pcm, -1.0, 1.0) * 32767).astype("<i2").tobytes()
        await self._send(
            "session.input_audio.append", audio=base64.b64encode(data).decode()
        )

    async def _append(self, kind: str, text: str, work_id: str | None) -> None:
        for piece in pieces(text):
            await self._send(
                f"session.{kind}.append",
                event_id=f"event_{uuid.uuid4().hex}",
                delegation_id=work_id,
                content=piece,
            )

    async def tell(self, text: str, work_id: str | None = None) -> None:
        await self._append("commentary", text, work_id)

    async def note(self, text: str, work_id: str | None = None) -> None:
        await self._append("thinking", text, work_id)

    async def events(self) -> AsyncIterator[LiveEvent]:
        try:
            async for raw in self._ws:
                event = json.loads(raw)
                kind = event["type"]
                if kind == "session.output_audio.delta":
                    pcm = np.frombuffer(base64.b64decode(event["delta"]), "<i2")
                    yield SpokenAudio(pcm.astype(np.float32) / 32768.0)
                elif kind == "session.input_transcript.delta":
                    yield HeardText(event["delta"])
                elif kind == "session.output_transcript.delta":
                    yield SpokenText(event["delta"])
                elif kind == "session.delegation.created":
                    yield WorkRequested(event["delegation"]["id"])
                elif kind in ("session.usage.updated", "session.closed"):
                    seconds = (event.get("usage") or {}).get("seconds")
                    if isinstance(seconds, int | float):
                        yield Usage(float(seconds))
                    if kind == "session.closed":
                        return
                elif kind == "error":
                    logger.warning("Live voice error: %s", _error_text(event))
        except websockets.ConnectionClosed as exc:
            logger.warning("Live voice connection closed: %s", exc)
        finally:
            self._ended.set()

    async def close(self) -> None:
        if self._ws is None:
            return
        try:
            async with asyncio.timeout(CLOSE_TIMEOUT_SEC):
                await self._send("session.close")
                await self._ended.wait()
        except (TimeoutError, websockets.ConnectionClosed):
            logger.warning("Live voice session did not close cleanly")
        finally:
            await self._ws.close()


def _error_text(event: dict[str, Any]) -> str:
    error = event.get("error")
    return str(error.get("message") if isinstance(error, dict) else error)[:300]
