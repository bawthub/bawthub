import assert from "node:assert/strict";
import test from "node:test";

import { normalizeHistoryPayload } from "./history/normalize";
import { projectInterruptTimeline } from "./interruptTimeline";
import { setCurrentDisplayedThread } from "./threads/currentDisplayedThread";
import { useChatStore } from "./useChatStore";
import { dispatchUnifiedEvent } from "./useUnifiedEventStream";

// TASK-1509: one long turn with two owner steers and one bot steer between
// them. The bot steer must read as delivered inside the turn, never as a new
// message under the finished reply, both live and after a reload.
const bot = "test-steer-turn-order";
const session = "thread-steer-order";
const ownerAuthor = { entity_type: "user", entity_id: "owner", display_name: "Owner", status: "canonical" };
const senderAuthor = { entity_type: "bot", entity_id: "sender", display_name: "Sender", status: "canonical" };

/** Server rows exactly as persisted, in timestamp order. */
const rows = [
  { id: "trigger", role: "user", content: "Fix the board", timestamp: 1000, author: ownerAuthor },
  { id: "owner-early", role: "user", content: "Also the rows", timestamp: 1100, author: ownerAuthor,
    interrupt_source_message_id: "trigger", interrupt_content_offset: 630 },
  { id: "bot-steer", role: "user", content: "Message from bot 'sender': REQUEST_CHANGES", timestamp: 2600,
    author: senderAuthor, interrupt_source_message_id: "trigger", interrupt_content_offset: 4100 },
  { id: "owner-late", role: "user", content: "Looks good", timestamp: 3200, author: ownerAuthor,
    interrupt_source_message_id: "trigger", interrupt_content_offset: 7769 },
  { id: "reply", role: "assistant", content: "Done.", timestamp: 3221, author: senderAuthor,
    reply_to_message_id: "trigger" },
];

function assertDeliveredInsideTurn(messages: Parameters<typeof projectInterruptTimeline>[0]) {
  const projected = projectInterruptTimeline(messages);
  // Nothing from inside the turn is left in the transcript below the reply.
  assert.deepEqual(projected.visibleMessages.map(m => m.id), ["trigger", "reply"]);
  assert.deepEqual(
    projected.interruptsBySourceMessageId.trigger.map(i => [i.message.id, i.offset]),
    [["owner-early", 630], ["bot-steer", 4100], ["owner-late", 7769]],
  );
  assert.equal(projected.hostMessageIdByInterruptId["bot-steer"], "reply");
}

test("live: a bot steer stays inside the turn after the reply commits", () => {
  useChatStore.setState(useChatStore.getInitialState());
  setCurrentDisplayedThread(bot, session);
  const store = useChatStore.getState();
  store.setMessages(bot, normalizeHistoryPayload({ messages: rows.slice(0, 2) }).messages);
  store.addActiveTurn(bot, "turn-long");
  store.setTurnMessageMapping(bot, "turn-long", "trigger");

  for (const row of [rows[2], rows[3]]) {
    dispatchUnifiedEvent(JSON.stringify({
      _type: "steer_message", bot_id: bot, user_id: "owner", turn_id: "turn-long",
      message_id: row.id, session_id: session, content: row.content, author: row.author,
      interrupt_source_message_id: row.interrupt_source_message_id,
      interrupt_content_offset: row.interrupt_content_offset, ts: row.timestamp,
    }), "owner");
  }
  // The live commit stamps the reply 1ms after its prompt, so it sorts ABOVE
  // every message that arrived during the turn. Only the anchor keeps them in.
  store.upsertMessage(bot, { id: "reply", role: "assistant", content: "Done.",
    timestamp: new Date(1000 * 1000 + 1).toISOString(), replyToMessageId: "trigger" });

  assertDeliveredInsideTurn(store.getBotState(bot).messages);
});

test("reload: the persisted bot steer renders inside the turn", () => {
  assertDeliveredInsideTurn(normalizeHistoryPayload({ messages: rows }).messages);
});
