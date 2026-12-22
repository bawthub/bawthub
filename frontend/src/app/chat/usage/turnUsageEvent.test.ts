import assert from "node:assert/strict";
import test from "node:test";
import { contextRingState } from "./contextRing";
import { parseTurnUsageEvent } from "./turnUsageEvent";

test("parses normalized live turn usage from unified SSE", () => {
  const parsed = parseTurnUsageEvent({
    turn_id: "turn-1",
    trigger_message_id: "user-1",
    bot_id: "snark",
    model: "openai_chatgpt/gpt-5.6-sol",
    token_usage: {
      input_tokens: 1_885,
      cache_read_tokens: 137_728,
      cache_creation_tokens: 0,
      output_tokens: 44,
      resident_tokens: 139_613,
      context_window: 372_000,
      usage_status: "partial",
    },
    ts: 1_785_000_000,
  });

  assert.deepEqual(parsed, {
    botId: "snark",
    turnId: "turn-1",
    userMessageId: "user-1",
    model: "openai_chatgpt/gpt-5.6-sol",
    usage: {
      input_tokens: 1_885,
      cache_read_tokens: 137_728,
      cache_creation_tokens: 0,
      output_tokens: 44,
      resident_tokens: 139_613,
      context_window: 372_000,
      max_output_tokens: null,
      total_cost_usd: null,
      usage_status: "partial",
    },
    updatedAt: 1_785_000_000_000,
  });
});

test("HTTP sidecar can supply bot and message routing fallbacks", () => {
  const parsed = parseTurnUsageEvent({
    turn_id: "turn-2",
    token_usage: {
      input_tokens: 12,
      cache_read_tokens: 20,
      cache_creation_tokens: 0,
      output_tokens: 3,
    },
  }, "nova", "user-2");

  assert.equal(parsed?.botId, "nova");
  assert.equal(parsed?.userMessageId, "user-2");
  assert.equal(parsed?.usage.usage_status, "partial");
});

test("rejects malformed token usage", () => {
  assert.equal(parseTurnUsageEvent({
    turn_id: "turn-3",
    bot_id: "snark",
    token_usage: { resident_tokens: 50 },
  }), null);
});

test("a live snapshot keeps the compact point the finished meter shows", () => {
  const parsed = parseTurnUsageEvent({
    turn_id: "turn-l", trigger_message_id: "user-l", bot_id: "sample",
    token_usage: { input_tokens: 2, cache_read_tokens: 200_000, cache_creation_tokens: 0, output_tokens: 16,
      context_window: 250_000, auto_compact_threshold: 217_000, usage_status: "partial" },
    ts: 1,
  });
  assert.ok(parsed);
  const ring = contextRingState(parsed.usage);
  assert.equal(ring.limit, 250_000);
  assert.equal(ring.compactAt, 217_000);
  assert.equal(ring.tone, "red");
});

test("keeps the compaction action and outcome so the timeline marker can render", () => {
  const parsed = parseTurnUsageEvent({
    turn_id: "turn-c", trigger_message_id: "user-c", bot_id: "sample",
    token_usage: { input_tokens: 1, cache_read_tokens: 0, cache_creation_tokens: 0, output_tokens: 2,
      context_action: "compact", context_action_outcome: "failed" },
    ts: 1,
  });
  assert.equal(parsed?.usage.context_action, "compact");
  assert.equal(parsed?.usage.context_action_outcome, "failed");
});

test("keeps the automatic fresh-session action and its percentage", () => {
  const parsed = parseTurnUsageEvent({
    turn_id: "turn-n", trigger_message_id: "user-n", bot_id: "sample",
    token_usage: { input_tokens: 1, cache_read_tokens: 0, cache_creation_tokens: 0, output_tokens: 2,
      context_action: "auto_new", context_action_outcome: "success", context_action_percent: 85 },
    ts: 1,
  });
  assert.equal(parsed?.usage.context_action, "auto_new");
  assert.equal(parsed?.usage.context_action_percent, 85);
});
