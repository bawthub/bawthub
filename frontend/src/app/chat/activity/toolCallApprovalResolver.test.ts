// TASK-1609: a tool card an approve_ops holder decided names that bot, from
// history and from the live approval_resolved event, and a later history row
// without the name never erases it.
import assert from "node:assert/strict";
import test from "node:test";

import { mapToolEventsByMessageId, mergeActivityCalls, type ToolCallEvent, type ToolCallItem } from "./agentActivity";

const gated = (extra: Partial<ToolCallItem> = {}): ToolCallItem => ({
  index: 1,
  iteration: 1,
  name: "mcp__bawthub__ops_run",
  arguments: { operation: "llm-bawt.restart-app" },
  result: "queued",
  status: "completed",
  call_id: "call-ops",
  tool_use_id: "toolu_ops",
  approval_request_id: "req-1",
  approval_status: "approved",
  ...extra,
});

const event = (calls: ToolCallItem[]): ToolCallEvent => ({
  turn_id: "turn-1",
  message_id: "msg-1",
  turn_ended_at: "2026-10-28T00:00:10Z",
  created_at: "2026-10-28T00:00:00Z",
  tool_calls: calls,
});

const cards = (calls: ToolCallItem[]) => mapToolEventsByMessageId([event(calls)])["msg-1"];

test("history names the bot that decided and its reason", () => {
  const [card] = cards([gated({ approval_resolved_by_bot: "gavel", approval_resolution_message: "routine restart" })]);
  assert.equal(card.approvalResolvedByBot, "gavel");
  assert.equal(card.approvalResolutionMessage, "routine restart");
});

test("a person's decision carries no bot", () => {
  const [card] = cards([gated()]);
  assert.equal(card.approvalResolvedByBot, undefined);
  assert.equal(card.approvalResolutionMessage, undefined);
});

test("a later history row without the resolver keeps the named bot", () => {
  const named = cards([gated({ approval_resolved_by_bot: "gavel", approval_resolution_message: "ok" })]);
  const [merged] = mergeActivityCalls(named, cards([gated()]));
  assert.equal(merged.approvalResolvedByBot, "gavel");
  assert.equal(merged.approvalResolutionMessage, "ok");
});
