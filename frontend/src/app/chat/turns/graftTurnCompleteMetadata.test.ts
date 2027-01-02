import assert from "node:assert/strict";
import test, { mock } from "node:test";

import { applyTurnCompleteMetadata } from "./graftTurnCompleteMetadata";
import { normalizeMessageAuthor } from "../messageAuthor";
import { useChatStore } from "../useChatStore";

// TASK-661: the changed-file summary (and token usage) must graft onto the
// assistant bubble that answered THIS turn — resolved by the turn→user-message
// mapping or canonical assistant identity, never an unrelated latest reply.

test("live completion stamps token usage and bubble display with completion time", () => {
  const botId = "test-context-cache-anchor";
  useChatStore.setState({ bots: {}, turnCompletions: {} });
  const store = useChatStore.getState();
  store.setMessages(botId, [
    {
      id: "u1",
      role: "user",
      content: "long turn",
      timestamp: "2026-08-01T08:56:33.584540-04:00",
    },
    {
      id: "a1",
      role: "assistant",
      content: "done",
      timestamp: "2026-08-01T09:03:35.550689-04:00",
    },
  ]);
  store.setTurnMessageMapping(botId, "turn-1", "u1");

  applyTurnCompleteMetadata({
    _type: "turn_complete",
    turn_id: "turn-1",
    bot_id: botId,
    user_id: "operator",
    status: "completed",
    token_usage: {
      input_tokens: 1885,
      cache_read_tokens: 137728,
      cache_creation_tokens: 0,
      output_tokens: 14479,
      context_window: 372000,
    },
    ts: Date.parse("2026-08-01T09:03:35.550689-04:00") / 1000,
  });

  const assistant = useChatStore.getState().getBotState(botId).messages
    .find((message) => message.id === "a1");
  const completedAt = Date.parse("2026-08-01T09:03:35.550689-04:00") / 1000;
  assert.equal(assistant?.tokenUsage?.cache_read_tokens, 137728);
  assert.equal(assistant?.completedAt, completedAt);
  assert.equal(
    assistant?.timestamp,
    "2026-08-01T09:03:35.550689-04:00",
    "completion display metadata must not rewrite the ordering timestamp",
  );
});

for (const order of ["reply first", "completion first"] as const) {
  test(`a completion flagged with no tool calls marks only its own reply (${order})`, () => {
    const botId = `test-no-tools-${order}`;
    useChatStore.setState({ bots: {}, turnCompletions: {} });
    const store = useChatStore.getState();
    const reply = { id: "a2", role: "assistant" as const, content: "I checked the logs.", timestamp: 4 };
    store.setMessages(botId, [
      { id: "u1", role: "user", content: "hi", timestamp: 1 },
      { id: "a1", role: "assistant", content: "hello", timestamp: 2 },
      { id: "u2", role: "user", content: "check the logs", timestamp: 3 },
      ...(order === "reply first" ? [reply] : []),
    ]);
    store.setTurnMessageMapping(botId, "turn-2", "u2");
    applyTurnCompleteMetadata({
      _type: "turn_complete", turn_id: "turn-2", bot_id: botId, user_id: "operator",
      status: "completed", no_tools_recorded: true, ts: 5,
    });
    if (order === "completion first") store.upsertMessage(botId, reply);

    const flagged = useChatStore.getState().getBotState(botId).messages.filter((m) => m.noToolsRecorded);
    assert.deepEqual(flagged.map((m) => m.id), ["a2"]);
  });
}

test("assistant-commit cleanup timer does not keep a settled process alive", () => {
  const botId = "test-pending-assistant-timer";
  useChatStore.setState({ bots: {}, turnCompletions: {} });
  const store = useChatStore.getState();
  store.setMessages(botId, [{ id: "u1", role: "user", content: "go", timestamp: 100 }]);
  store.setTurnMessageMapping(botId, "turn-1", "u1");
  const timerSpy = mock.method(globalThis, "setTimeout");
  const clearSpy = mock.method(globalThis, "clearTimeout");
  try {
    assert.equal(applyTurnCompleteMetadata({
      _type: "turn_complete", turn_id: "turn-1", bot_id: botId,
      user_id: "test-user", status: "completed",
      token_usage: { input_tokens: 1, cache_read_tokens: 0, cache_creation_tokens: 0, output_tokens: 1 }, ts: 520,
    }), false);
    const timer = timerSpy.mock.calls.find(({ arguments: args }) => args[1] === 30_000)?.result;
    assert.ok(timer && typeof timer === "object" && "hasRef" in timer);
    assert.equal(timer.hasRef(), false, "best-effort cleanup must not pin Node after a test finishes");
    store.upsertMessage(botId, { id: "a1", role: "assistant", replyToMessageId: "u1", content: "done", timestamp: 521 });
    assert.ok(clearSpy.mock.calls.some(({ arguments: args }) => args[0] === timer),
      "an assistant arriving normally still cancels the cleanup timer");
  } finally {
    timerSpy.mock.restore();
    clearSpy.mock.restore();
  }
});

test("live completion stamps display time even without token usage", () => {
  const botId = "test-completion-display-no-usage";
  useChatStore.setState({ bots: {}, turnCompletions: {} });
  const store = useChatStore.getState();
  store.setMessages(botId, [
    { id: "u1", role: "user", content: "go", timestamp: 100 },
    { id: "a1", role: "assistant", content: "done", timestamp: 100.001 },
  ]);
  store.setTurnMessageMapping(botId, "turn-1", "u1");

  const applied = applyTurnCompleteMetadata({
    _type: "turn_complete",
    turn_id: "turn-1",
    bot_id: botId,
    user_id: "operator",
    status: "completed",
    ts: 520,
  });

  const assistant = useChatStore.getState().getBotState(botId).messages
    .find((message) => message.id === "a1");
  assert.equal(applied, true);
  assert.equal(assistant?.timestamp, 100.001);
  assert.equal(assistant?.completedAt, 520);
});

const APP = { entity_type: "system", entity_id: "bawthub", status: "canonical", display_name: "BawtHub", color: "slate" };

for (const committedFirst of [true, false]) {
  test(`TASK-4791: a line the app wrote is shown as the app's (reply ${committedFirst ? "before" : "after"} the end event)`, () => {
    const botId = `test-app-line-${committedFirst}`;
    useChatStore.setState({ bots: {}, turnCompletions: {} });
    const store = useChatStore.getState();
    const bot = normalizeMessageAuthor({ entity_type: "bot", entity_id: botId, display_name: "Sample" });
    const reply = { id: "a1", role: "assistant" as const, content: "⚠️ Turn failed", author: bot, timestamp: 101 };
    store.setMessages(botId, [{ id: "u1", role: "user", content: "hi", timestamp: 100 }]);
    store.setTurnMessageMapping(botId, "turn-1", "u1");
    if (committedFirst) store.upsertMessage(botId, reply);
    applyTurnCompleteMetadata({
      _type: "turn_complete", turn_id: "turn-1", bot_id: botId, user_id: "operator", status: "error",
      assistant_message_id: "a1", assistant_author: APP, ts: 102,
    });
    if (!committedFirst) store.upsertMessage(botId, reply);
    const shown = useChatStore.getState().getBotState(botId).messages.find((message) => message.id === "a1");
    assert.equal(shown?.author?.displayName, "BawtHub");
    assert.equal(shown?.author?.entityType, "system");
  });
}
