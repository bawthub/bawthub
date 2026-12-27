"""Start a call's reply without the turn that would normally lead to it."""

from bawthub.handler import BawtHubHandler
from bawthub.llm.spoken_answer import last_user_text
from bawthub.reply import Reply


def start_reply(handler: BawtHubHandler, scripted: str | None = None) -> Reply:
    handler.reply = Reply(
        handler.output_queue,
        scripted=scripted,
        unsent_words=""
        if scripted
        else last_user_text(handler.chatbot.chat_history).strip(),
        message_i=len(handler.chatbot.chat_history),
    )
    return handler.reply
