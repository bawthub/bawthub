"""Voice calls bind to the selected chat without leaking a previous scope."""

from typing import TypedDict, cast
from unittest.mock import AsyncMock, Mock

import pytest

from bawthub.handler import BawtHubHandler
from bawthub.openai_realtime_api_events import SessionConfig


class ScopeUpdate(TypedDict, total=False):
    bot_id: str
    user_id: str


@pytest.fixture
def handler() -> BawtHubHandler:
    value = BawtHubHandler()
    value.recorder = None
    value.user_id = "fixture-owner"
    value.bot_id = "fixture-bot"
    value.session_id = "fixture-session"
    value.chatbot.conversation_state = Mock(return_value="waiting_for_user")
    value.interrupt_bot = AsyncMock()
    return value


@pytest.mark.asyncio
async def test_omitted_binding_survives_unrelated_session_update(
    handler: BawtHubHandler,
) -> None:
    await handler.update_session(SessionConfig(allow_recording=False, paused=True))
    assert handler.session_id == "fixture-session"
    cast(AsyncMock, handler.interrupt_bot).assert_not_awaited()


@pytest.mark.asyncio
@pytest.mark.parametrize("session_id", [None, "another-session"])
async def test_binding_change_interrupts_old_turn_before_mutating(
    handler: BawtHubHandler, session_id: str | None
) -> None:
    cast(Mock, handler.chatbot.conversation_state).return_value = "bot_speaking"

    async def interrupt(**_: object) -> None:
        assert handler.session_id == "fixture-session"

    cast(AsyncMock, handler.interrupt_bot).side_effect = interrupt
    await handler.update_session(
        SessionConfig(allow_recording=False, session_id=session_id)
    )
    assert handler.session_id == session_id
    cast(AsyncMock, handler.interrupt_bot).assert_awaited_once()


@pytest.mark.asyncio
@pytest.mark.parametrize("scope", [{"bot_id": "other-bot"}, {"user_id": "other-owner"}])
async def test_scope_change_clears_omitted_old_binding(
    handler: BawtHubHandler, scope: ScopeUpdate
) -> None:
    await handler.update_session(SessionConfig(allow_recording=False, **scope))
    assert handler.session_id is None


@pytest.mark.asyncio
async def test_new_scope_accepts_explicit_binding_for_server_validation(
    handler: BawtHubHandler,
) -> None:
    await handler.update_session(
        SessionConfig(
            allow_recording=False,
            bot_id="other-bot",
            session_id="other-bot-session",
        )
    )
    assert handler.bot_id == "other-bot"
    assert handler.session_id == "other-bot-session"


@pytest.mark.asyncio
async def test_repeated_same_binding_does_not_interrupt(
    handler: BawtHubHandler,
) -> None:
    cast(Mock, handler.chatbot.conversation_state).return_value = "bot_speaking"
    await handler.update_session(
        SessionConfig(allow_recording=False, session_id="fixture-session")
    )
    cast(AsyncMock, handler.interrupt_bot).assert_not_awaited()
