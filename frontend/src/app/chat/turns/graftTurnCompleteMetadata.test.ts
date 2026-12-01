import assert from "node:assert/strict";
import test, { mock } from "node:test";

import {
  applyTurnCompleteMetadata,
  resolveAssistantId,
} from "./graftTurnCompleteMetadata";
import { useChatStore } from "../useChatStore";

// TASK-661: the changed-file summary (and token usage) must graft onto the
// assistant bubble that answered THIS turn — resolved by the turn→user-message
// mapping or canonical assistant identity, never an unrelated latest reply.

test("resolves the assistant message immediately after the mapped user message", () => {
  const msgs = [
    { id: "u1", role: "user" },
    { id: "a1", role: "assistant" },
    { id: "u2", role: "user" },
    { id: "a2", role: "assistant" },
  ];
  assert.equal(resolveAssistantId(msgs, "u2"), "a2");
  assert.equal(resolveAssistantId(msgs, "u1"), "a1");
});

test("does not stamp an unrelated assistant when no mapping exists", () => {
  const msgs = [
    { id: "u1", role: "user" },
    { id: "a1", role: "assistant" },
    { id: "a2", role: "assistant" },
  ];
  assert.equal(resolveAssistantId(msgs, undefined), null);
  assert.equal(resolveAssistantId(msgs, "missing-user"), null);
  assert.equal(resolveAssistantId(msgs, undefined, "a1"), "a1");
});

test("waits when the mapped user message has no following assistant yet", () => {
  const msgs = [
    { id: "a-old", role: "assistant" },
    { id: "u1", role: "user" },
  ];
  // Race: turn_complete arrived before the assistant row committed. The
  // completion ledger carries metadata to the future row; mutating a-old would
  // decorate the previous turn with this turn's files and token usage.
  assert.equal(resolveAssistantId(msgs, "u1"), null);
});

test("returns null when there is no assistant message at all", () => {
  assert.equal(resolveAssistantId([{ id: "u1", role: "user" }], "u1"), null);
  assert.equal(resolveAssistantId([], undefined), null);
});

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
