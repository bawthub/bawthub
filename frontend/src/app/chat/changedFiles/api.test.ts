import assert from "node:assert/strict";
import test from "node:test";
import {
  fetchConversationChangedFiles,
  markConversationChangedFilesCommitted,
} from "./api";

const aggregate = {
  turn_id: "turn-2",
  turn_ids: ["turn-1", "turn-2"],
  files: [],
  total_files: 0,
  total_additions: 0,
  total_deletions: 0,
};

const otherAggregate = {
  ...aggregate,
  turn_id: "turn-1",
  turn_ids: ["turn-1"],
};

test("fetchConversationChangedFiles scopes an explicit conversation", async () => {
  const original = globalThis.fetch;
  let requestedUrl = "";
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    requestedUrl = String(input);
    return new Response(JSON.stringify({ session_id: "session-1", summary: aggregate, other_summary: otherAggregate }), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
  }) as typeof fetch;
  try {
    const result = await fetchConversationChangedFiles("loopy", "operator", "session-1", "turn-2");
    assert.equal(result.sessionId, "session-1");
    assert.deepEqual(result.summary.turn_ids, ["turn-1", "turn-2"]);
    assert.deepEqual(result.otherSummary.turn_ids, ["turn-1"]);
    const url = new URL(requestedUrl, "https://dev.bawthub.com");
    assert.equal(url.searchParams.get("bot_id"), "loopy");
    assert.equal(url.searchParams.get("user_id"), "operator");
    assert.equal(url.searchParams.get("session_id"), "session-1");
  } finally {
    globalThis.fetch = original;
  }
});

test("fetchConversationChangedFiles anchors active mode to the displayed turn", async () => {
  const original = globalThis.fetch;
  let requestedUrl = "";
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    requestedUrl = String(input);
    return new Response(JSON.stringify({ session_id: "previous-session", summary: aggregate }), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
  }) as typeof fetch;
  try {
    const result = await fetchConversationChangedFiles("loopy", "operator", null, "turn-2");
    const url = new URL(requestedUrl, "https://dev.bawthub.com");
    assert.equal(url.searchParams.has("session_id"), false);
    assert.equal(url.searchParams.get("anchor_turn_id"), "turn-2");
    assert.equal(result.sessionId, "previous-session");
  } finally {
    globalThis.fetch = original;
  }
});

test("fetchConversationChangedFiles tolerates the pre-partition response during reload", async () => {
  const original = globalThis.fetch;
  globalThis.fetch = (async () => new Response(
    JSON.stringify({ session_id: "session-1", summary: aggregate }),
    { status: 200, headers: { "Content-Type": "application/json" } },
  )) as typeof fetch;
  try {
    const result = await fetchConversationChangedFiles("loopy", "operator", null, "turn-2");
    assert.equal(result.otherSummary.total_files, 0);
    assert.deepEqual(result.otherSummary.turn_ids, []);
  } finally {
    globalThis.fetch = original;
  }
});

test("markConversationChangedFilesCommitted posts the selected turn scope", async () => {
  const original = globalThis.fetch;
  let requestedBody = "";
  globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
    requestedBody = String(init?.body ?? "");
    return new Response(JSON.stringify({ marked_files: 3 }), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
  }) as typeof fetch;
  try {
    await markConversationChangedFilesCommitted({
      botId: "loopy",
      userId: "operator",
      sessionId: "session-1",
      turnIds: ["turn-1", "turn-2"],
    });
    assert.deepEqual(JSON.parse(requestedBody), {
      bot_id: "loopy",
      user_id: "operator",
      session_id: "session-1",
      turn_ids: ["turn-1", "turn-2"],
    });
  } finally {
    globalThis.fetch = original;
  }
});
