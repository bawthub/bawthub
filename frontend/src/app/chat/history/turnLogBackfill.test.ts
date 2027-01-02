import assert from "node:assert/strict";
import test from "node:test";

import { backfillFromTurnLogs } from "./turnLogBackfill";
import type { Message } from "../useChatStore";

const visibleMessages: Message[] = [
  {
    id: "user-visible",
    role: "user",
    content: "visible thread prompt",
    timestamp: "2026-08-01T08:56:33.584540-04:00",
  },
  {
    id: "assistant-visible",
    role: "assistant",
    content: "visible answer",
    timestamp: "2026-08-01T09:03:35.550689-04:00",
  },
];

test("metadata-only backfill hydrates exact visible turn without importing foreign rows", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response(JSON.stringify({
    turns: [
      {
        id: "turn-foreign",
        trigger_message_id: "user-foreign",
        user_prompt: "must not enter selected thread",
        response_preview: "foreign answer",
        created_at: "2026-08-01T09:04:00-04:00",
        ended_at: "2026-08-01T09:04:01-04:00",
        token_usage: {
          input_tokens: 1,
          cache_read_tokens: 2,
          cache_creation_tokens: 0,
          output_tokens: 3,
        },
      },
      {
        id: "turn-visible",
        trigger_message_id: "user-visible",
        model: "gpt-5.6-sol@openai-oauth",
        created_at: "2026-08-01T08:56:33.584540-04:00",
        ended_at: "2026-08-01T09:03:35.550689-04:00",
        token_usage: {
          input_tokens: 1885,
          cache_read_tokens: 137728,
          cache_creation_tokens: 0,
          output_tokens: 14479,
          context_window: 372000,
        },
      },
    ],
  }), { status: 200, headers: { "Content-Type": "application/json" } });

  try {
    const result = await backfillFromTurnLogs({
      selectedBot: "snark",
      selectedUser: "operator",
      usedUserFilter: true,
      mappedMessages: visibleMessages.map((message) => ({ ...message })),
      nextHasMore: false,
      nextOldestTimestamp: null,
      synthesizeMissingMessages: false,
    });

    assert.equal(result.mappedMessages.length, 2, "foreign turn must not synthesize rows");
    const assistant = result.mappedMessages.find((message) => message.id === "assistant-visible");
    assert.equal(assistant?.tokenUsage?.cache_read_tokens, 137728);
    assert.equal(assistant?.model, "gpt-5.6-sol@openai-oauth");
    assert.equal(assistant?.completedAt, "2026-08-01T09:03:35.550689-04:00");
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("concurrent turn metadata attaches by assistant id, not next-assistant adjacency", async () => {
  const originalFetch = globalThis.fetch;
  const crossed: Message[] = [
    { id: "user-quick", role: "user", content: "quick", timestamp: 100 },
    { id: "user-profile", role: "user", content: "profile", timestamp: 101 },
    { id: "assistant-quick", role: "assistant", content: "brief", timestamp: 102 },
    { id: "assistant-profile", role: "assistant", content: "work", timestamp: 103 },
  ];
  globalThis.fetch = async () => new Response(JSON.stringify({
    turns: [
      {
        id: "turn-profile",
        trigger_message_id: "user-profile",
        assistant_message_id: "assistant-profile",
        ended_at: "2026-08-03T08:16:45-04:00",
        token_usage: { input_tokens: 20, cache_read_tokens: 200, cache_creation_tokens: 0, output_tokens: 40 },
      },
      {
        id: "turn-quick",
        trigger_message_id: "user-quick",
        assistant_message_id: "assistant-quick",
        ended_at: "2026-08-03T08:16:04-04:00",
        token_usage: { input_tokens: 10, cache_read_tokens: 100, cache_creation_tokens: 0, output_tokens: 4 },
      },
    ],
  }), { status: 200, headers: { "Content-Type": "application/json" } });

  try {
    const result = await backfillFromTurnLogs({
      selectedBot: "snark",
      selectedUser: "operator",
      usedUserFilter: true,
      mappedMessages: crossed,
      nextHasMore: false,
      nextOldestTimestamp: null,
      synthesizeMissingMessages: false,
    });
    const quick = result.mappedMessages.find((message) => message.id === "assistant-quick");
    const profile = result.mappedMessages.find((message) => message.id === "assistant-profile");
    assert.equal(quick?.replyToMessageId, "user-quick");
    assert.equal(profile?.replyToMessageId, "user-profile");
    // Exact rows take model/usage/completion from their own history row; the
    // backfill no longer re-grafts them from a recent-turns window.
    assert.equal(quick?.tokenUsage, undefined);
    assert.equal(profile?.tokenUsage, undefined);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("reload keeps in-progress file snapshots out of final assistant cards", async () => {
  const originalFetch = globalThis.fetch;
  const changedFiles = (turnId: string) => ({
    turn_id: turnId,
    total_files: 1,
    total_additions: 4,
    total_deletions: 0,
    files: [{ turn_id: turnId, repo_key: "repo", path: "example.ts" }],
  });
  globalThis.fetch = async () => new Response(JSON.stringify({
    turns: [
      { id: "active", trigger_message_id: "user-active", assistant_message_id: "assistant-active",
        status: "streaming", ended_at: null, changed_files: changedFiles("active") },
      { id: "legacy-active", trigger_message_id: "user-legacy", status: "streaming",
        ended_at: null, changed_files: changedFiles("legacy-active") },
      { id: "done", trigger_message_id: "user-done", assistant_message_id: "assistant-done",
        status: "ok", ended_at: "2026-08-03T08:16:45-04:00", changed_files: changedFiles("done") },
    ],
  }), { status: 200 });

  try {
    const result = await backfillFromTurnLogs({
      selectedBot: "snark", selectedUser: "operator", usedUserFilter: true,
      mappedMessages: [
        { id: "user-active", role: "user", content: "active", timestamp: 100 },
        { id: "assistant-active", role: "assistant", content: "partial", timestamp: 101 },
        { id: "user-legacy", role: "user", content: "legacy", timestamp: 102 },
        { id: "assistant-legacy", role: "assistant", content: "partial", timestamp: 103 },
        { id: "user-done", role: "user", content: "done", timestamp: 104 },
        { id: "assistant-done", role: "assistant", content: "complete", timestamp: 105 },
      ],
      nextHasMore: false, nextOldestTimestamp: null,
      synthesizeMissingMessages: false,
    });
    const byId = (id: string) => result.mappedMessages.find((message) => message.id === id);
    assert.equal(byId("assistant-active")?.changedFiles, undefined);
    assert.equal(byId("assistant-legacy")?.changedFiles, undefined);
    assert.deepEqual(byId("assistant-done")?.changedFiles, changedFiles("done"));
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("TASK-4833: a running turn never takes Narrator's line as its reply", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response(JSON.stringify({
    turns: [{ id: "running", trigger_message_id: "user-1", status: "streaming", ended_at: null }],
  }), { status: 200 });
  try {
    const line = { id: "lv-own-1", role: "assistant" as const, content: "One sec.", timestamp: 101, tellsMessageId: "user-1" };
    const result = await backfillFromTurnLogs({
      selectedBot: "sample", selectedUser: "operator", usedUserFilter: true,
      mappedMessages: [{ id: "user-1", role: "user", content: "hi", timestamp: 100 }, line],
      nextHasMore: false, nextOldestTimestamp: null,
      synthesizeMissingMessages: false,
    });
    assert.deepEqual(result.mappedMessages[1], line);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("mixed epoch-second and ISO timestamps keep enriched recent rows in the tail", async () => {
  const originalFetch = globalThis.fetch;
  const baseSeconds = Date.parse("2026-08-01T13:00:00Z") / 1000;
  const canonicalMessages: Message[] = [];
  for (let index = 6; index <= 10; index += 1) {
    canonicalMessages.push(
      {
        id: `user-${index}`,
        role: "user",
        content: `prompt ${index}`,
        timestamp: baseSeconds + index * 60,
      },
      {
        id: `assistant-${index}`,
        role: "assistant",
        content: `answer ${index}`,
        timestamp: baseSeconds + index * 60 + 1,
      },
    );
  }

  const turns = Array.from({ length: 10 }, (_, offset) => {
    const index = 10 - offset;
    return {
      id: `turn-${index}`,
      trigger_message_id: `user-${index}`,
      user_prompt: `prompt ${index}`,
      response_preview: `answer ${index}`,
      created_at: new Date((baseSeconds + index * 60) * 1000).toISOString(),
      ended_at: new Date((baseSeconds + index * 60 + 30) * 1000).toISOString(),
      model: "gpt-5.6-sol@openai-oauth",
      token_usage: {
        input_tokens: index,
        cache_read_tokens: index * 1000,
        cache_creation_tokens: 0,
        output_tokens: index * 10,
        context_window: 372000,
      },
    };
  });

  globalThis.fetch = async (input) => {
    const url = String(input);
    if (/\/api\/chat\/turn-logs\/turn-\d+$/.test(url)) {
      const turnId = url.split("/").at(-1) || "";
      const index = Number(turnId.replace("turn-", ""));
      return new Response(JSON.stringify({ response: `answer ${index}` }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }
    return new Response(JSON.stringify({ turns }), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
  };

  try {
    const result = await backfillFromTurnLogs({
      selectedBot: "snark",
      selectedUser: "operator",
      usedUserFilter: true,
      mappedMessages: canonicalMessages,
      nextHasMore: false,
      nextOldestTimestamp: null,
    });

    assert.deepEqual(
      result.mappedMessages.map((message) => message.id),
      canonicalMessages.map((message) => message.id),
      "older synthetic turn-log rows must sort before the canonical recent tail",
    );
    const latest = result.mappedMessages.find((message) => message.id === "assistant-10");
    assert.equal(latest?.tokenUsage?.cache_read_tokens, 10000);
    assert.equal(
      latest?.completedAt,
      new Date((baseSeconds + 10 * 60 + 30) * 1000).toISOString(),
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});

// TASK-1631: a server-owned turn (approval continuation) read before its user
// row reaches /v1/history used to synthesize `${turn.id}-user`. turn_start then
// upserted the canonical trigger id beside it, and the same continuation card
// rendered twice. The synthesized row must carry the canonical id.
test("in-flight turn synthesizes its user row under the canonical trigger id", async () => {
  const { useChatStore } = await import("../useChatStore");
  const originalFetch = globalThis.fetch;
  const triggerId = "cdfa0b21-44bb-5bd4-b4d3-a27fc74034d6";
  globalThis.fetch = async (input: RequestInfo | URL) => {
    const url = String(input);
    if (/turn-logs\/[^?]+$/.test(url)) {
      return new Response(JSON.stringify({ response_preview: "" }), { status: 200 });
    }
    return new Response(JSON.stringify({
      turns: [{
        id: "turn-approval-cont-1",
        trigger_message_id: triggerId,
        user_prompt: "[LLM_BAWT_MCP_TOOL_RESULT] ops_run executed",
        response_preview: "partial",
        status: "streaming",
        created_at: "2026-10-28T10:00:00Z",
        trigger_author: { entity_type: "system", entity_id: "approval-continuation:mcp", display_name: "Tool result", status: "canonical" },
      }],
    }), { status: 200, headers: { "Content-Type": "application/json" } });
  };

  try {
    const result = await backfillFromTurnLogs({
      selectedBot: "al-test-1631",
      selectedUser: "",
      usedUserFilter: false,
      mappedMessages: visibleMessages.map((message) => ({ ...message })),
      nextHasMore: false,
      nextOldestTimestamp: null,
    });

    const users = result.mappedMessages.filter((m) => m.role === "user");
    assert.deepEqual(users.map((m) => m.id), ["user-visible", triggerId]);
    assert.equal(users[1].author?.displayName, "Tool result", "never credited to the viewer or left unknown");
    assert.ok(!result.mappedMessages.some((m) => m.id?.endsWith("-user")), "no turn-id synthetic");
    const assistant = result.mappedMessages.find((m) => m.id === "turn-approval-cont-1-assistant");
    assert.equal(assistant?.replyToMessageId, triggerId, "assistant pairs with the canonical row");

    // turn_start's canonical upsert folds into the synthesized row.
    const store = useChatStore.getState();
    store.setMessages("al-test-1631", result.mappedMessages);
    store.upsertMessage("al-test-1631", {
      id: triggerId, role: "user", content: "[LLM_BAWT_MCP_TOOL_RESULT] ops_run executed",
      timestamp: "2026-10-28T10:00:00Z",
    });
    const stored = useChatStore.getState().getBotState("al-test-1631").messages;
    assert.equal(stored.filter((m) => m.role === "user" && m.content?.toString().includes("MCP_TOOL_RESULT")).length, 1);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("a canonical row already in the store is not synthesized again", async () => {
  const { useChatStore } = await import("../useChatStore");
  const originalFetch = globalThis.fetch;
  const triggerId = "trigger-already-live";
  useChatStore.getState().setMessages("al-test-1631b", [
    { id: triggerId, role: "user", content: "live prompt (edited render)", timestamp: "2026-10-28T10:00:00Z" },
  ]);
  globalThis.fetch = async (input: RequestInfo | URL) => {
    if (/turn-logs\/[^?]+$/.test(String(input))) return new Response("{}", { status: 200 });
    return new Response(JSON.stringify({
      turns: [{
        id: "turn-live", trigger_message_id: triggerId, user_prompt: "live prompt",
        response_preview: "partial", created_at: "2026-10-28T10:00:00Z",
      }],
    }), { status: 200 });
  };
  try {
    const result = await backfillFromTurnLogs({
      selectedBot: "al-test-1631b", selectedUser: "", usedUserFilter: false,
      mappedMessages: visibleMessages.map((message) => ({ ...message })),
      nextHasMore: false, nextOldestTimestamp: null,
    });
    assert.ok(!result.mappedMessages.some((m) => m.id === triggerId), "store already owns the row");
    assert.ok(!result.mappedMessages.some((m) => m.id === "turn-live-assistant"), "orphan assistant dropped");
  } finally {
    globalThis.fetch = originalFetch;
  }
});

// TASK-2034: filling in history under a browser-owned stream can see an empty
// /v1/history tail. The no-history branch must apply the same live-store check,
// or the running turn's partial assistant marks the live user row answered and
// freezes the streaming bubble to a stale snapshot.
test("empty history under a live store does not synthesize the running turn", async () => {
  const { useChatStore } = await import("../useChatStore");
  const originalFetch = globalThis.fetch;
  const bot = "byte-test-2034";
  const triggerId = "trigger-live-2034";
  useChatStore.getState().setMessages(bot, [
    { id: triggerId, role: "user", content: "live prompt", timestamp: "2026-11-05T02:00:00Z" },
  ]);
  globalThis.fetch = async (input: RequestInfo | URL) => {
    if (/turn-logs\/[^?]+$/.test(String(input))) return new Response("{}", { status: 200 });
    return new Response(JSON.stringify({
      turns: [
        {
          id: "turn-old", trigger_message_id: "user-old", user_prompt: "earlier prompt",
          response_preview: "earlier answer", created_at: "2026-11-05T01:00:00Z", ended_at: "2026-11-05T01:00:05Z",
        },
        {
          id: "turn-live", trigger_message_id: triggerId, assistant_message_id: "assistant-live-2034",
          user_prompt: "live prompt", response_preview: "partial", created_at: "2026-11-05T02:00:00Z", ended_at: null,
        },
        {
          id: "turn-legacy-live", user_prompt: "live prompt", response_preview: "legacy partial",
          created_at: "2026-11-05T02:00:01Z", ended_at: null,
        },
      ],
    }), { status: 200 });
  };
  try {
    const result = await backfillFromTurnLogs({
      selectedBot: bot, selectedUser: "", usedUserFilter: false,
      mappedMessages: [], nextHasMore: false, nextOldestTimestamp: null,
    });
    const ids = result.mappedMessages.map((m) => m.id);
    assert.deepEqual(ids, ["user-old", "turn-old-assistant"], "only the finished, unseen turn is synthesized");
  } finally {
    globalThis.fetch = originalFetch;
    useChatStore.getState().clearMessages(bot);
  }
});

test("empty history with an empty store keeps the full turn-log backlog", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (input: RequestInfo | URL) => {
    if (/turn-logs\/[^?]+$/.test(String(input))) return new Response("{}", { status: 200 });
    return new Response(JSON.stringify({
      turns: [{
        id: "turn-only", trigger_message_id: "user-only", user_prompt: "only prompt",
        response_preview: "only answer", created_at: "2026-11-05T01:00:00Z", ended_at: "2026-11-05T01:00:05Z",
      }],
    }), { status: 200 });
  };
  try {
    const result = await backfillFromTurnLogs({
      selectedBot: "byte-test-2034-empty", selectedUser: "", usedUserFilter: false,
      mappedMessages: [], nextHasMore: false, nextOldestTimestamp: null,
    });
    assert.deepEqual(result.mappedMessages.map((m) => m.id), ["user-only", "turn-only-assistant"]);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("a merge keeps every loaded message, however many a page brought", async () => {
  const at = 1_790_000_000;
  // Twelve rows, two past the limit: a prompt whose reply Narrator told in eleven lines.
  const page: Message[] = Array.from({ length: 12 }, (_, n) => ({
    id: n ? `lv-${n}` : "prompt", role: n ? "assistant" as const : "user" as const, content: `row ${n}`, timestamp: at + n,
  }));
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => Response.json({ turns: [
    { id: "turn-older", trigger_message_id: "older", user_prompt: "older prompt", response_preview: "older", created_at: new Date((at - 60) * 1000).toISOString(), ended_at: new Date((at - 50) * 1000).toISOString() },
    { id: "turn-newer", trigger_message_id: "newer", user_prompt: "newer prompt", response_preview: "newer", created_at: new Date((at + 60) * 1000).toISOString(), ended_at: new Date((at + 70) * 1000).toISOString() },
  ] });
  try {
    const { mappedMessages } = await backfillFromTurnLogs({
      selectedBot: "snark", selectedUser: "operator", usedUserFilter: true, mappedMessages: page.map((m) => ({ ...m })),
      nextHasMore: false, nextOldestTimestamp: null, synthesizeMissingMessages: true,
    });
    assert.deepEqual(mappedMessages.slice(0, 12).map((m) => m.id), page.map((m) => m.id));
    assert.ok(mappedMessages.some((m) => m.content === "newer prompt"));
    assert.ok(!mappedMessages.some((m) => m.content === "older prompt"));
  } finally { globalThis.fetch = originalFetch; }
});
