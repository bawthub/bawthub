import assert from "node:assert/strict";
import test from "node:test";

import {
  mapToolEventsByHistoryMessages,
  mergeActivityCalls,
  resolveToolStatus,
  upsertStreamingToolCall,
  type ToolActivityCall,
} from "./agentActivity";

test("service.tool_call marks completed when status/result is present", () => {
  const calls = upsertStreamingToolCall([], {
    messageId: "m1",
    name: "search_docs",
    arguments: { query: "gpu" },
    status: "completed",
    result: { text: "done" },
  });

  assert.equal(calls.length, 1);
  assert.equal(calls[0].status, "completed");
  assert.deepEqual(calls[0].result, { text: "done" });
});

test("completed tool_call update merges with pending even when args are omitted", () => {
  const pending = upsertStreamingToolCall([], {
    messageId: "m4",
    name: "web_search",
    arguments: { query: "release notes" },
  });

  const updated = upsertStreamingToolCall(pending, {
    messageId: "m4",
    name: "web_search",
    status: "completed",
    result: "Search complete",
  });

  assert.equal(updated.length, 1);
  assert.equal(updated[0].status, "completed");
  assert.equal(updated[0].result, "Search complete");
});

test("legacy service.tool_call without status/result stays pending", () => {
  assert.equal(resolveToolStatus(undefined, undefined), "pending");

  const calls: ToolActivityCall[] = upsertStreamingToolCall([], {
    messageId: "m3",
    name: "legacy_tool",
    arguments: { raw: true },
  });

  assert.equal(calls.length, 1);
  assert.equal(calls[0].status, "pending");
  assert.equal(calls[0].result, null);
});

test("historical events link to history messages via timestamp/role fallback", () => {
  const mapped = mapToolEventsByHistoryMessages(
    [
      {
        turn_id: "turn-1",
        created_at: "2026-02-28T10:00:10.000Z",
        // Legacy event without an identity may use the bounded timestamp fallback.
        message_role: "user",
        message_timestamp: Date.parse("2026-02-28T10:00:00.000Z") / 1000,
        tool_calls: [
          {
            name: "repo_search",
            arguments: { q: "nextcloud" },
            result: "ok",
            status: "completed",
            index: 1,
            iteration: 1,
          },
        ],
      },
    ],
    [
      {
        id: "history-user-1",
        role: "user",
        timestamp: "2026-02-28T10:00:00.000Z",
      },
    ],
  );

  assert.ok(mapped["history-user-1"]);
  assert.equal(mapped["history-user-1"].length, 1);
  assert.equal(mapped["history-user-1"][0].name, "repo_search");
});

test("canonical trigger outside the loaded thread is never mapped by timestamp", () => {
  const mapped = mapToolEventsByHistoryMessages([{
    turn_id: "turn-other-thread", message_id: "other-thread-user", message_role: "user",
    created_at: "2026-02-28T10:00:05.000Z",
    message_timestamp: Date.parse("2026-02-28T10:00:00.000Z") / 1000,
    tool_calls: [{ name: "Bash", status: "completed", result: "done" }],
  }], [{ id: "visible-thread-user", role: "user", timestamp: "2026-02-28T10:00:00.000Z" }]);
  assert.deepEqual(mapped, {});
  const synthetic = mapToolEventsByHistoryMessages([{
    turn_id: "turn-other-thread", message_id: "other-thread-user", message_role: "user",
    created_at: "2026-02-28T10:00:05.000Z",
    tool_calls: [{ name: "Bash", status: "completed", result: "done" }],
  }], [{ id: "turn-other-thread-user", role: "user" }]);
  assert.equal(synthetic["turn-other-thread-user"]?.length, 1, "exact same-turn synthetic user is a safe fallback");
  const unrelatedSynthetic = mapToolEventsByHistoryMessages([{
    turn_id: "turn-other-thread", message_id: "other-thread-user", message_role: "user",
    created_at: "2026-02-28T10:00:05.000Z",
    tool_calls: [{ name: "Bash", status: "completed", result: "done" }],
  }], [{ id: "turn-visible-thread-user", role: "user", timestamp: "2026-02-28T10:00:05.000Z" }]);
  assert.deepEqual(unrelatedSynthetic, {}, "a different turn's synthetic row remains isolated");
});

test("historical event with assistant message_id anchors to preceding user message", () => {
  const mapped = mapToolEventsByHistoryMessages(
    [
      {
        turn_id: "turn-2",
        created_at: "2026-02-28T10:01:10.000Z",
        message_id: "history-assistant-2",
        message_role: "assistant",
        tool_calls: [
          {
            name: "companion_memory_search",
            arguments: { q: "gpu" },
            result: "ok",
            status: "completed",
            index: 1,
            iteration: 1,
          },
        ],
      },
    ],
    [
      { id: "history-user-2", role: "user", timestamp: "2026-02-28T10:01:00.000Z" },
      { id: "history-assistant-2", role: "assistant", timestamp: "2026-02-28T10:01:05.000Z" },
    ],
  );

  assert.ok(mapped["history-user-2"]);
  assert.equal(mapped["history-user-2"].length, 1);
  assert.equal(mapped["history-user-2"][0].name, "companion_memory_search");
});

// ---- mergeActivityCalls callId deduplication tests ----

test("mergeActivityCalls deduplicates by callId across different keys", () => {
  // Simulates: pendingActivityByMessageId has a pending call from delta.tool_calls,
  // activityByMessageId has a completed call from unified stream tool_end.
  // They have different keys but same callId.
  const pending: ToolActivityCall[] = [{
    key: "stream:local-user-123:1000:0:get_weather:fp1",
    turnId: "stream-turn",
    messageId: "local-user-123",
    createdAt: "2026-03-08T10:00:00.000Z",
    index: 0,
    iteration: 1,
    name: "get_weather",
    arguments: { location: "NYC" },
    result: null,
    status: "pending",
    callId: "call_abc123",
  }];

  const completed: ToolActivityCall[] = [{
    key: "stream:local-user-123:2000:0:get_weather:fp2",
    turnId: "turn-xyz",
    messageId: "local-user-123",
    createdAt: "2026-03-08T10:00:01.000Z",
    index: 0,
    iteration: 1,
    name: "get_weather",
    arguments: { location: "NYC" },
    result: "72°F, sunny",
    status: "completed",
    callId: "call_abc123",
  }];

  const merged = mergeActivityCalls(pending, completed);

  assert.equal(merged.length, 1, "should deduplicate to 1 entry");
  assert.equal(merged[0].status, "completed");
  assert.equal(merged[0].result, "72°F, sunny");
  assert.equal(merged[0].callId, "call_abc123");
});

test("mergeActivityCalls keeps separate entries when callIds differ", () => {
  const call1: ToolActivityCall[] = [{
    key: "k1",
    turnId: "t1",
    messageId: "m1",
    createdAt: "2026-03-08T10:00:00.000Z",
    index: 0,
    iteration: 1,
    name: "get_weather",
    arguments: { location: "NYC" },
    result: null,
    status: "pending",
    callId: "call_aaa",
  }];

  const call2: ToolActivityCall[] = [{
    key: "k2",
    turnId: "t1",
    messageId: "m1",
    createdAt: "2026-03-08T10:00:01.000Z",
    index: 1,
    iteration: 1,
    name: "get_time",
    arguments: { tz: "EST" },
    result: "10:00 AM",
    status: "completed",
    callId: "call_bbb",
  }];

  const merged = mergeActivityCalls(call1, call2);

  assert.equal(merged.length, 2, "different callIds should not deduplicate");
});

test("mergeActivityCalls deduplicates a tool_end without callId by name+status", () => {
  // A tool_end with no call_id should match the pending call by name
  const pending: ToolActivityCall[] = [{
    key: "stream:m1:1000:0:search_docs:fp1",
    turnId: "turn-oc",
    messageId: "m1",
    createdAt: "2026-03-08T10:00:00.000Z",
    index: 0,
    iteration: 1,
    name: "search_docs",
    arguments: { query: "test" },
    result: null,
    status: "pending",
    // no callId
  }];

  const completed: ToolActivityCall[] = [{
    key: "stream:m1:2000:0:search_docs:fp2",
    turnId: "turn-oc",
    messageId: "m1",
    createdAt: "2026-03-08T10:00:01.000Z",
    index: 0,
    iteration: 1,
    name: "search_docs",
    arguments: null,
    result: "Found 3 results",
    status: "completed",
    // no callId on the tool_end
  }];

  const merged = mergeActivityCalls(pending, completed);

  assert.equal(merged.length, 1, "should deduplicate by name when no callId");
  assert.equal(merged[0].status, "completed");
  assert.equal(merged[0].result, "Found 3 results");
});

test("upsertStreamingToolCall matches by callId for tool_end updates", () => {
  // Simulates tool_start creating an entry, then tool_end updating it by callId
  const afterStart = upsertStreamingToolCall([], {
    messageId: "m1",
    turnId: "turn-1",
    name: "web_search",
    arguments: { q: "test" },
    callId: "call_xyz",
    iteration: 1,
    status: "pending",
  });

  assert.equal(afterStart.length, 1);
  assert.equal(afterStart[0].callId, "call_xyz");
  assert.equal(afterStart[0].status, "pending");

  // tool_end arrives with same callId
  const afterEnd = upsertStreamingToolCall(afterStart, {
    messageId: "m1",
    turnId: "turn-1",
    name: "web_search",
    callId: "call_xyz",
    iteration: 1,
    result: "search results here",
    status: "completed",
  });

  assert.equal(afterEnd.length, 1, "should update existing, not create new");
  assert.equal(afterEnd[0].status, "completed");
  assert.equal(afterEnd[0].result, "search results here");
  assert.equal(afterEnd[0].callId, "call_xyz");
});
