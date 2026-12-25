import assert from "node:assert/strict";
import test from "node:test";

import { deduplicateMessages, useChatStore, type Message } from "./useChatStore";
import { normalizeMessageAuthor } from "./messageAuthor";

function iso(epochS: number): string {
  return new Date(epochS * 1000).toISOString();
}

const NOW_S = Date.now() / 1000;

test("repeated identical messages with their own ids all stay", () => {
  const rows: Message[] = [
    { id: "user-1", role: "user", content: "/new", timestamp: iso(NOW_S - 2) },
    { id: "reply-1", role: "assistant", content: "Session reset.", timestamp: iso(NOW_S - 1) },
    { id: "user-2", role: "user", content: "/new", timestamp: iso(NOW_S) },
    { id: "reply-2", role: "assistant", content: "Session reset.", timestamp: iso(NOW_S + 1) },
  ];
  assert.deepEqual(deduplicateMessages([...rows, ...rows]).map((m) => m.id), rows.map((m) => m.id));
});

test("interrupt anchor survives persisted-copy reconciliation", () => {
  const local: Message = {
    id: "interrupt",
    role: "user",
    content: "change direction",
    timestamp: iso(NOW_S),
    interruptSourceMessageId: "source-user",
    interruptContentOffset: 42,
  };
  const server: Message = {
    id: "interrupt",
    role: "user",
    content: "change direction",
    timestamp: iso(NOW_S + 0.5),
  };

  const result = deduplicateMessages([local, server]);

  assert.equal(result.length, 1);
  assert.equal(result[0].id, "interrupt");
  assert.equal(result[0].interruptSourceMessageId, "source-user");
  assert.equal(result[0].interruptContentOffset, 42);
});

test("reasoning handoff: streamed reasoning survives a persisted-copy merge", () => {
  const reasoningSegments = [{ offset: 0, text: "streamed thought process" }];
  const local: Message = {
    id: "reasoning-reply",
    role: "assistant",
    content: "final answer",
    reasoning: "streamed thought process",
    reasoningSegments,
    timestamp: iso(NOW_S),
  };
  const server: Message = {
    id: "reasoning-reply",
    role: "assistant",
    content: "final answer",
    timestamp: iso(NOW_S + 0.5),
  };

  const result = deduplicateMessages([local, server]);

  assert.equal(result.length, 1);
  assert.equal(result[0].id, "reasoning-reply");
  assert.equal(result[0].reasoning, "streamed thought process");
  assert.deepEqual(result[0].reasoningSegments, reasoningSegments);
});

test("reasoning handoff: same-id history replay cannot erase existing reasoning", () => {
  const stored: Message = {
    id: "assistant-reasoning",
    role: "assistant",
    content: "final answer",
    reasoning: "already visible thought process",
    timestamp: iso(NOW_S),
  };
  const historyWithoutReasoning: Message = {
    id: "assistant-reasoning",
    role: "assistant",
    content: "final answer",
    timestamp: iso(NOW_S),
  };

  const result = deduplicateMessages([stored, historyWithoutReasoning]);

  assert.equal(result.length, 1);
  assert.equal(result[0].reasoning, "already visible thought process");
});

test("completion time handoff: same-id history replay fills missing display time", () => {
  const stored: Message = {
    id: "assistant-completion",
    role: "assistant",
    content: "final answer",
    timestamp: iso(NOW_S - 420),
  };
  const historyWithCompletion: Message = {
    id: "assistant-completion",
    role: "assistant",
    content: "final answer",
    timestamp: iso(NOW_S - 420),
    completedAt: iso(NOW_S),
  };

  const result = deduplicateMessages([stored, historyWithCompletion]);

  assert.equal(result.length, 1);
  assert.equal(result[0].timestamp, stored.timestamp);
  assert.equal(result[0].completedAt, historyWithCompletion.completedAt);
});

test("profile color patch repaints matching cached authors across bot buckets", () => {
  const store = useChatStore.getState();
  const operator = normalizeMessageAuthor({
    entity_type: "user",
    entity_id: "operator",
    status: "canonical",
    display_name: "Operator",
    color: "emerald",
  });
  const other = normalizeMessageAuthor({
    entity_type: "user",
    entity_id: "other",
    status: "canonical",
    display_name: "Other",
    color: "rose",
  });
  for (const botId of ["test-author-snark", "test-author-gavel"]) {
    store.setMessages(botId, [
      { id: `${botId}-operator`, role: "user", content: "hello", author: operator },
      { id: `${botId}-other`, role: "user", content: "other", author: other },
    ]);
  }

  store.patchAuthorPresentation("user", "OPERATOR", { color: "#0042a9" });

  for (const botId of ["test-author-snark", "test-author-gavel"]) {
    const messages = useChatStore.getState().getBotState(botId).messages;
    assert.equal(messages.find((message) => message.author?.entityId === "operator")?.author?.color, "#0042a9");
    assert.equal(messages.find((message) => message.author?.entityId === "other")?.author?.color, "rose");
  }
});

test("authoritative history refresh replaces stale resolved presentation", () => {
  const botId = "test-author-refresh";
  const store = useChatStore.getState();
  store.setMessages(botId, [{
    id: "operator-old",
    role: "user",
    content: "hello",
    author: normalizeMessageAuthor({
      entity_type: "user",
      entity_id: "operator",
      status: "canonical",
      display_name: "Operator",
      color: "emerald",
    }),
  }]);
  const fresh = normalizeMessageAuthor({
    entity_type: "user",
    entity_id: "operator",
    status: "canonical",
    display_name: "Operator",
    color: "#0042a9",
  });

  store.refreshAuthorPresentation("user", "operator", fresh);

  assert.equal(
    useChatStore.getState().getBotState(botId).messages[0]?.author,
    fresh,
  );
});

// TASK-3013: a quiet resync with identical rows must not replace the list.
test("identical author refresh keeps the transcript array referentially equal", () => {
  const botId = "tab-return-bot";
  const author = normalizeMessageAuthor({
    entity_type: "bot", entity_id: "tab-return-bot", status: "canonical",
    display_name: "Sample", color: "#336699",
  });
  const store = useChatStore.getState();
  store.setMessages(botId, [
    { id: "a1", role: "assistant", content: "hi", timestamp: iso(NOW_S), author },
  ]);
  const before = useChatStore.getState().getBotState(botId).messages;
  store.refreshAuthorPresentation("bot", "tab-return-bot", { ...author! });
  assert.equal(useChatStore.getState().getBotState(botId).messages, before);
});

test("a reply cut off by a lost connection takes the saved text and keeps local reasoning", () => {
  const local: Message = { id: "cut", role: "assistant", content: "The first ha", reasoning: "thinking", timestamp: iso(NOW_S) };
  const server: Message = { id: "cut", role: "assistant", content: "The first half and the rest.", timestamp: iso(NOW_S) };
  const [merged] = deduplicateMessages([local, server]);
  assert.equal(merged.content, "The first half and the rest.");
  assert.equal(merged.reasoning, "thinking");
});

test("a reply that differs only in added line breaks keeps its local text", () => {
  const local: Message = { id: "breaks", role: "assistant", content: "One.\n\nTwo.", timestamp: iso(NOW_S) };
  const server: Message = { id: "breaks", role: "assistant", content: "One.Two.", timestamp: iso(NOW_S) };
  assert.equal(deduplicateMessages([local, server])[0], local);
});

test("an empty saved copy never blanks a reply", () => {
  const local: Message = { id: "blank", role: "assistant", content: "Kept", timestamp: iso(NOW_S) };
  assert.equal(deduplicateMessages([local, { ...local, content: "" }])[0].content, "Kept");
});
