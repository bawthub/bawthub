"""Asking llm-bawt about a bot a call is on, or is about to be on."""

from logging import getLogger
from typing import Any
from urllib.parse import quote

import httpx

from bawthub.constants import LLM_SERVER
from bawthub.llm_client import client as llm_client
from bawthub.openai_realtime_api_events import Speaker

logger = getLogger(__name__)


async def call_bot_profile(bot_id: str) -> dict[str, Any] | None:
    """This bot's profile, or None when llm-bawt no longer has it (TASK-3317).

    Only a definite 404 refuses; if llm-bawt can't be asked, the profile is
    empty, the call goes on and llm-bawt still refuses any turn for a missing bot.
    """
    try:
        async with llm_client(3) as http:
            response = await http.get(
                f"{LLM_SERVER}/v1/bots/{quote(bot_id.lower(), safe='')}/profile"
            )
    except httpx.HTTPError as exc:
        logger.warning("Could not check bot %s exists (%s)", bot_id, type(exc).__name__)
        return {}
    if response.status_code == 404:
        return None
    try:
        profile = response.json() if response.is_success else {}
    except ValueError:
        profile = {}
    return profile if isinstance(profile, dict) else {}


async def pickup_line(bot_id: str) -> str:
    """What the call says at once when it was just moved to this bot (TASK-4754).

    Worded in llm-bawt's prompts, by whether the bot is busy. Empty if it can't be
    asked: the call goes on without the line.
    """
    try:
        async with llm_client(3) as http:
            response = await http.get(
                f"{LLM_SERVER}/v1/bots/{quote(bot_id.lower(), safe='')}/call-pickup"
            )
            response.raise_for_status()
            return str(response.json().get("line") or "")
    except (httpx.HTTPError, ValueError) as exc:
        logger.warning("No pickup line for bot %s (%s)", bot_id, type(exc).__name__)
        return ""


def is_private(profile: dict[str, Any]) -> bool:
    """Whether only an admin may know of this bot; one whose tags can't be read counts."""
    tags = profile.get("tags")
    return (
        not isinstance(tags, list)
        or "private" in tags
        or profile.get("include_in_global_search") is False
    )


def usual_speaker(profile: dict[str, Any]) -> Speaker:
    """Who speaks on this bot's calls when the caller hasn't said (TASK-4246, TASK-4751)."""
    settings = profile.get("settings") or {}
    if settings.get("live_voice_model"):
        return "openai"
    return "narrator" if settings.get("narrates_calls") else "bot"
