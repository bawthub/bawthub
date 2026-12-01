from logging import getLogger
from typing import Any, Literal

ConversationState = Literal["waiting_for_user", "user_speaking", "bot_speaking"]

logger = getLogger(__name__)


class Chatbot:
    def __init__(self):
        self.chat_history: list[dict[Any, Any]] = []

    def conversation_state(self) -> ConversationState:
        if not self.chat_history:
            return "waiting_for_user"

        last_message = self.chat_history[-1]
        if last_message["role"] == "assistant":
            return "bot_speaking"
        if last_message["role"] == "user":
            if last_message["content"].strip() != "":
                return "user_speaking"
            return "waiting_for_user"
        return "waiting_for_user"

    async def add_chat_message_delta(
        self,
        delta: str,
        role: Literal["user", "assistant"],
        generating_message_i: int | None = None,
    ) -> bool:
        if (
            generating_message_i is not None
            and len(self.chat_history) > generating_message_i
        ):
            logger.warning(
                f"Tried to add {delta=} {role=} "
                f"but {generating_message_i=} didn't match"
            )
            return False

        if not self.chat_history or self.chat_history[-1]["role"] != role:
            self.chat_history.append({"role": role, "content": delta})
            return True

        last_message: str = self.chat_history[-1]["content"]

        needs_space_left = last_message != "" and not last_message[-1].isspace()
        needs_space_right = delta != "" and not delta[0].isspace()

        if needs_space_left and needs_space_right:
            delta = " " + delta

        self.chat_history[-1]["content"] += delta
        return last_message == ""

    def messages_for_llm(self):
        if not self.chat_history:
            return [{"role": "user", "content": "Hello!"}]
        return self.chat_history

    def last_message(self, role: str) -> str | None:
        valid_messages = [
            message
            for message in self.chat_history
            if message["role"] == role and message["content"].strip() != ""
        ]
        if valid_messages:
            return valid_messages[-1]["content"]
        return None
