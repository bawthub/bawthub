"""Independent queue-reply identity regression; no live services or bots."""

import json

import httpx
import pytest
from openai import AsyncOpenAI

from bawthub.llm import llm_utils
from bawthub.llm.llm_utils import StatelessLLMStream


@pytest.mark.asyncio
async def test_default_bot_voice_preserves_resolved_identity_for_reply(
    monkeypatch: pytest.MonkeyPatch,
):
    def respond(request: httpx.Request) -> httpx.Response:
        if request.method == "POST":
            body = json.loads(request.content)
            assert "bot_id" not in body  # Supported backend-default bot selection.
            return httpx.Response(
                200,
                text=(
                    "data: "
                    + json.dumps(
                        {
                            "object": "chat.completion.queued",
                            "delivery_id": "delivery-review",
                            "user_message_id": body["user_message_id"],
                            "bot_id": "review-resolved-bot",
                            "user_id": "review-user",
                        }
                    )
                    + "\n\ndata: [DONE]\n\n"
                ),
            )
        # The real reply route requires bot_id with min_length=1. A blank bot
        # produces HTTP 422 before it can resolve the already-accepted reply.
        assert request.url.params.get("bot_id") == "review-resolved-bot", (
            "Voice reply must use the backend-resolved bot"
        )
        return httpx.Response(
            200,
            json={
                "delivery_id": "delivery-review",
                "status": "DELIVERED",
                "response_text": "Verified reply",
            },
        )

    http = httpx.AsyncClient(transport=httpx.MockTransport(respond))
    monkeypatch.setattr(llm_utils.httpx, "AsyncClient", lambda **_kwargs: http)
    llm = StatelessLLMStream(
        AsyncOpenAI(api_key="test", base_url="http://review.invalid/v1"),
        bot=None,
        user_id="review-user",
    )
    result = [
        text async for text in llm.chat_completion([{"role": "user", "content": "Hi"}])
    ]
    assert result[-1] == "Verified reply"
