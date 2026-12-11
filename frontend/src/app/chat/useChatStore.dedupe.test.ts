import assert from "node:assert/strict";
import test from "node:test";

import { deduplicateMessages, useChatStore, type Message } from "./useChatStore";
import { normalizeMessageAuthor } from "./messageAuthor";

const RESET_TEXT = "Session reset. Ready for a new conversation.";

function iso(epochS: number): string {
  return new Date(epochS * 1000).toISOString();
}

const NOW_S = Date.now() / 1000;

test("fresh local message does NOT collapse into an older identical server row (repeated /new)", () => {
  // Server rows from a PREVIOUS /new, 26s ago — well outside clock-skew
  // slack.  The fresh local commit of the same confirmation text must
  // survive (regression: the /new bubble flashed then vanished).
  const messages: Message[] = [
    { id: "srv-user-1", role: "user", content: "/new", timestamp: iso(NOW_S - 26) },
    { id: "srv-asst-1", role: "assistant", content: RESET_TEXT, timestamp: iso(NOW_S - 25) },
    { id: "local-user-2", role: "user", content: "/new", timestamp: iso(NOW_S) },
    { id: "local-assistant-2", role: "assistant", content: RESET_TEXT, timestamp: iso(NOW_S + 0.001) },
  ];
  const result = deduplicateMessages(messages);
  const ids = result.map((m) => m.id);
  assert.ok(ids.includes("local-user-2"), "fresh local /new must survive");
  assert.ok(ids.includes("local-assistant-2"), "fresh local reset confirmation must survive");
  assert.equal(result.length, 4);
});

test("local message DOES collapse into its newer persisted server copy", () => {
  const messages: Message[] = [
    { id: "local-assistant-1", role: "assistant", content: RESET_TEXT, timestamp: iso(NOW_S) },
    { id: "srv-asst-1", role: "assistant", content: RESET_TEXT, timestamp: iso(NOW_S + 1) },
  ];
  const result = deduplicateMessages(messages);
  assert.equal(result.length, 1);
  assert.equal(result[0].id, "srv-asst-1");
});

test("local message collapses into a server copy that is slightly older (clock skew)", () => {
  const messages: Message[] = [
    { id: "local-assistant-1", role: "assistant", content: RESET_TEXT, timestamp: iso(NOW_S) },
    { id: "srv-asst-1", role: "assistant", content: RESET_TEXT, timestamp: iso(NOW_S - 3) },
  ];
  const result = deduplicateMessages(messages);
  assert.equal(result.length, 1);
  assert.equal(result[0].id, "srv-asst-1");
});

test("agent turn: local copy at user-msg time collapses into turn-end server row minutes later", () => {
  const messages: Message[] = [
    { id: "local-assistant-1", role: "assistant", content: "long agent answer", timestamp: iso(NOW_S - 300) },
    { id: "srv-asst-1", role: "assistant", content: "long agent answer", timestamp: iso(NOW_S) },
  ];
  const result = deduplicateMessages(messages);
  assert.equal(result.length, 1);
  assert.equal(result[0].id, "srv-asst-1");
});

test("upsertMessage insert is NOT swallowed by an older identical server row", () => {
  const botId = "test-upsert-gate";
  const store = useChatStore.getState();
  store.setMessages(botId, [
    { id: "srv-asst-old", role: "assistant", content: RESET_TEXT, timestamp: iso(NOW_S - 26) },
  ]);
  store.upsertMessage(botId, {
    id: "local-assistant-new",
    role: "assistant",
    content: RESET_TEXT,
    timestamp: iso(NOW_S),
  });
  const msgs = useChatStore.getState().getBotState(botId).messages;
  assert.ok(
    msgs.some((m) => m.id === "local-assistant-new"),
    "fresh local insert must land despite older identical server row",
  );
});

test("upsertMessage insert IS suppressed when the persisted server copy already landed", () => {
  const botId = "test-upsert-gate-2";
  const store = useChatStore.getState();
  store.setMessages(botId, [
    { id: "srv-asst-new", role: "assistant", content: RESET_TEXT, timestamp: iso(NOW_S + 1) },
  ]);
  store.upsertMessage(botId, {
    id: "local-assistant-dup",
    role: "assistant",
    content: RESET_TEXT,
    timestamp: iso(NOW_S),
  });
  const msgs = useChatStore.getState().getBotState(botId).messages;
  assert.ok(
    !msgs.some((m) => m.id === "local-assistant-dup"),
    "re-projected local copy must not duplicate the already-merged server row",
  );
});

// ---------------------------------------------------------------------------
// Turn-end flash regression (see useTurnComplete.ts:223 + MessageList.tsx:516)
//
// At turn end, `useChatStreamSync` commits a `local-assistant-${ts}` row at
// terminal status; then `useTurnComplete` fetches /api/chat/history and runs
// `setMessages([...current, ...hist])`.  `deduplicateMessages` drops the
// local-* in favor of the server's persisted row with the same content.  The
// MessageList virtualizer's `getItemKey` is `messages[i].id`, so the row's
// React key swaps from `local-assistant-*` to the server id — the MessageItem
// unmounts and remounts, ReactMarkdown rebuilds, syntax-highlight reruns, and
// the row's measured height is recomputed.  That visible jank is the "flash"
// users see at turn end.
//
// Fix shape: preserve a separate `clientKey` field on the kept server row that
// carries the dropped local-*'s id forward, and have MessageList read
// `clientKey ?? id`.  The server id still wins for downstream activity / DB
// lookups; only the React key is stabilized.
// ---------------------------------------------------------------------------

test("turn-end flash: local-* id is carried forward as clientKey on the kept server row", () => {
  // Mirrors useTurnComplete.ts:220-223: current = what useChatStreamSync just
  // committed, hist = what /api/chat/history returns.
  const local: Message = {
    id: "local-assistant-1",
    role: "assistant",
    content: "hello world",
    timestamp: iso(NOW_S),
  };
  const server: Message = {
    id: "srv-asst-1",
    role: "assistant",
    content: "hello world",
    timestamp: iso(NOW_S + 0.5),
  };
  const result = deduplicateMessages([local, server]);
  assert.equal(result.length, 1, "duplicate collapsed");
  // Server id still wins for the canonical message id (activity / DB lookups).
  assert.equal(result[0].id, "srv-asst-1");
  // But the React key MUST be stable across the swap.  MessageList's
  // virtualizer getItemKey reads `clientKey ?? id`; with this set, the row
  // stays mounted across the local → server id transition (no remount flash).
  assert.equal(
    result[0].clientKey,
    "local-assistant-1",
    "kept server row must carry the dropped local-*'s id as clientKey so MessageList's getItemKey returns the same key before and after the merge",
  );
});

test("interrupt anchor survives persisted-copy reconciliation", () => {
  const local: Message = {
    id: "local-user-interrupt",
    role: "user",
    content: "change direction",
    timestamp: iso(NOW_S),
    interruptSourceMessageId: "source-user",
    interruptContentOffset: 42,
  };
  const server: Message = {
    id: "server-user-interrupt",
    role: "user",
    content: "change direction",
    timestamp: iso(NOW_S + 0.5),
  };

  const result = deduplicateMessages([local, server]);

  assert.equal(result.length, 1);
  assert.equal(result[0].id, "server-user-interrupt");
  assert.equal(result[0].interruptSourceMessageId, "source-user");
  assert.equal(result[0].interruptContentOffset, 42);
});

test("reasoning handoff: streamed reasoning survives a persisted-copy merge", () => {
  const reasoningSegments = [{ offset: 0, text: "streamed thought process" }];
  const local: Message = {
    id: "local-assistant-reasoning",
    role: "assistant",
    content: "final answer",
    reasoning: "streamed thought process",
    reasoningSegments,
    timestamp: iso(NOW_S),
  };
  const server: Message = {
    id: "srv-asst-reasoning",
    role: "assistant",
    content: "final answer",
    timestamp: iso(NOW_S + 0.5),
  };

  const result = deduplicateMessages([local, server]);

  assert.equal(result.length, 1);
  assert.equal(result[0].id, "srv-asst-reasoning");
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

test("turn-end flash: clientKey survives a subsequent history refetch", () => {
  // First merge: local committed + server arrives -> server with clientKey.
  const local: Message = {
    id: "local-assistant-1",
    role: "assistant",
    content: "hello",
    timestamp: iso(NOW_S),
  };
  const server: Message = {
    id: "srv-asst-1",
    role: "assistant",
    content: "hello",
    timestamp: iso(NOW_S + 0.5),
  };
  const after1 = deduplicateMessages([local, server]);
  assert.equal(after1[0].clientKey, "local-assistant-1");

  // Later: a routine history refetch brings back the same server row with no
  // clientKey hint.  First-occurrence-wins must preserve the stored row's
  // clientKey so the virtualizer row does not remount on subsequent merges.
  const storedRow = after1[0];
  const freshServerCopy: Message = { ...server };
  const after2 = deduplicateMessages([storedRow, freshServerCopy]);
  assert.equal(after2.length, 1);
  assert.equal(after2[0].id, "srv-asst-1");
  assert.equal(
    after2[0].clientKey,
    "local-assistant-1",
    "clientKey on stored row must survive subsequent history merges",
  );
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

test("turn-end flash: setMessages preserves clientKey end-to-end through the store", () => {
  // Higher-level check: the path useTurnComplete actually takes — committing
  // a local-* then setMessages([...current, ...hist]) — leaves the rendered
  // React key stable when read out of the store.
  const botId = "test-clientkey-store";
  const store = useChatStore.getState();
  store.clearMessages(botId);

  // Phase A: stream sync upserts the local-assistant-* at terminal status.
  store.upsertMessage(botId, {
    id: "local-assistant-flash",
    role: "user",
    content: "ignore-pair",
    timestamp: iso(NOW_S - 1),
  });
  store.upsertMessage(botId, {
    id: "local-assistant-flash",
    role: "assistant",
    content: "the answer",
    timestamp: iso(NOW_S),
  });
  const before = useChatStore.getState().getBotState(botId).messages;
  const keyBefore =
    before.find((m) => m.role === "assistant")?.clientKey ??
    before.find((m) => m.role === "assistant")?.id;
  assert.equal(keyBefore, "local-assistant-flash", "pre-merge React key");

  // Phase B: useTurnComplete merges history.  The server row has a different
  // id but the same content + same-or-newer timestamp.
  const current = useChatStore.getState().getBotState(botId).messages;
  const histServer: Message = {
    id: "srv-asst-flash",
    role: "assistant",
    content: "the answer",
    timestamp: iso(NOW_S + 0.5),
  };
  store.setMessages(botId, [...current, histServer]);

  const after = useChatStore.getState().getBotState(botId).messages;
  const asst = after.find((m) => m.role === "assistant");
  assert.ok(asst, "assistant row present after merge");
  assert.equal(asst!.id, "srv-asst-flash", "server id wins (canonical id)");
  const keyAfter = asst!.clientKey ?? asst!.id;
  assert.equal(
    keyAfter,
    "local-assistant-flash",
    "React key (clientKey ?? id) must NOT change across the merge — that swap is the turn-end flash",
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
