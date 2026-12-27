"""Asking llm-bawt about a bot a call is on, or is about to be on."""

from logging import getLogger
from typing import Any
from urllib.parse import quote

import httpx

from bawthub.constants import LLM_SERVER
from bawthub.llm_client import client as llm_client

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


def is_private(profile: dict[str, Any]) -> bool:
    """Whether only an admin may know of this bot; one whose tags can't be read counts."""
    tags = profile.get("tags")
    return (
        not isinstance(tags, list)
        or "private" in tags
        or profile.get("include_in_global_search") is False
    )


def has_live_voice(profile: dict[str, Any]) -> bool:
    """Whether a live speech model answers this bot's calls (TASK-4246)."""
    return bool((profile.get("settings") or {}).get("live_voice_model"))
