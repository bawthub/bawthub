"""TASK-3031: clean a finished spoken message through llm-bawt before it is sent.

llm-bawt's ``/v1/llm/transcript-cleanup`` runs a fast model that fixes
mishearings and grammar, or marks the utterance as noise. Any failure or a
slow answer keeps the raw words: cleanup must never cost the caller a message.
"""

from __future__ import annotations

import logging
from dataclasses import dataclass

from bawthub.connections import service_headers
from bawthub.llm_client import FAILURES, request_json

logger = logging.getLogger(__name__)

ROUTE = "/v1/llm/transcript-cleanup"
TIMEOUT_SEC = 2.5
MAX_CHARS = 2_000


@dataclass(frozen=True)
class Cleanup:
    text: str
    drop: bool = False


async def clean_transcript(
    text: str, recent: list[dict[str, str]], bot_id: str | None = None
) -> Cleanup:
    raw = Cleanup(text)
    if len(text) > MAX_CHARS:
        return raw
    headers = service_headers()
    if not headers:
        return raw
    body: dict = {"text": text, "recent": recent[-2:]}
    if bot_id:
        body["usage_bot_id"] = bot_id
    try:
        data = await request_json(
            "POST", ROUTE, deadline=TIMEOUT_SEC, json=body, headers=headers
        )
    except FAILURES as exc:
        logger.info("transcript cleanup skipped: %s", type(exc).__name__)
        return raw
    if not isinstance(data, dict):
        return raw
    cleaned = data.get("text")
    if not isinstance(cleaned, str) or not cleaned.strip():
        return raw
    logger.info(
        "transcript cleanup: %s in %s ms",
        "drop"
        if data.get("drop")
        else ("cleaned" if data.get("cleaned") else data.get("reason")),
        data.get("elapsed_ms"),
    )
    return Cleanup(text if data.get("drop") else cleaned, drop=data.get("drop") is True)
