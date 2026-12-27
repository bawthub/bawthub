/**
 * TASK-11: deliveries, wake-ups, ops catalog, approvals and self_house.
 * Fixtures are real tool_call_records results (trimmed, private text
 * scrubbed), in the envelope each tool actually returned.
 */

import React from "react";
import assert from "node:assert/strict";
import test from "node:test";
import { TOOL_RESULT_BODIES, toolResultRendererId } from "./registry";
import { toolResultSummary } from "./summaries";
import { call, markup } from "./testRender";

const text = (value: unknown) => [{ type: "text", text: JSON.stringify(value) }];
const wrapped = (value: unknown) => ({ result: JSON.stringify(value) });

function html(c: ReturnType<typeof call>): string {
  const Body = TOOL_RESULT_BODIES[toolResultRendererId(c.name)!];
  return markup(<Body call={c} expanded fallback={<p>Generic fallback</p>} />);
}

const DELIVERIES = text({
  deliveries: [
    { delivery_id: "delivery-28ee", status: "DISPATCHING", sender_bot_id: "coord-bot", target_bot_id: "build-bot", delivery_mode: "turn", task_id: "TASK-106", attempts: "1/5",
      created_at: "2026-11-25T00:38:10.468958+00:00", updated_at: "2026-11-25T00:41:45.634591+00:00",
      preview: "TASK-106: option A was chosen. Build the widget as specified…" },
    { delivery_id: "delivery-548e", status: "DELIVERED", sender_bot_id: "coord-bot", target_bot_id: "build-bot", delivery_mode: "turn", task_id: "TASK-106", attempts: "1/5",
      created_at: "2026-11-25T00:35:11.934014+00:00", delivered_at: "2026-11-25T00:41:45.300235+00:00",
      preview: "TASK-106: comparing five widget styles…" },
  ],
  total: 2,
});

const DELIVERY = text({
  delivery_id: "delivery-6e56", status: "DELIVERED", sender_bot_id: "author-bot", target_bot_id: "gate-bot", reply_mode: "async",
  attempt_count: 1, max_attempts: 5, task_id: "TASK-105", message_kind: "COORDINATION",
  created_at: "2026-11-25T00:26:13.994838+00:00", updated_at: "2026-11-25T00:26:22.146636+00:00",
});

const WAKEUP = wrapped({
  id: "3e1dd67a", bot_id: "author-bot", name: "wakeup:author-bot:0b03ccf8db1dbaec:Check CI result", description: "task_id=TASK-75",
  next_run_at: "2026-11-25T00:54:08.834852+00:00", lifecycle: "active",
  timing: { kind: "once", timezone: "UTC", once_at: "2026-11-25T00:54:08.834852Z", interval_seconds: null, cron_expression: null },
});

const OPERATION = text({ operation: {
  slug: "llm-bawt.restart-app", enabled: true, title: "Restart llm-bawt app", description: "Reload Python source in the `app` container.",
  risk_level: "medium", category: "restart", timeout_seconds: 1500,
  args_schema: { type: "object", properties: { expected_runtime_sha: { type: "string", description: "Full source revision covered by the exact-SHA gate" }, allow_dirty: { type: "boolean" } }, required: ["expected_runtime_sha"] },
} });

const OPERATIONS = text({ operations: [
  { slug: "bawthub.reconcile-backend-config", title: "Reconcile BawtHub backend configuration", summary: "Recreate the BawtHub backend from its declared Compose service", risk_level: "high", category: "configuration" },
  { slug: "bawthub.reconcile-dev-frontend-config", title: "Reconcile BawtHub dev frontend configuration", summary: "Recreate the dev frontend", risk_level: "medium", category: "configuration" },
] });

const APPROVAL = { request_id: "mcp-appr-c376", requested_by: "build-bot", created_at: "2026-11-24T20:18:28.656407Z", severity: "high",
  operation: "llm-bawt.restart-bridge", title: "Restart an agent bridge", risk_level: "high",
  args: { allow_dirty: false, bridge: "agent-harness-bridge", expected_runtime_sha: "4791885213e3efc67eb4dcd7b73fb9df06e091a2" } };

test("TASK-2620 control tools route through the registry", () => {
  for (const name of ["bots_deliveries_list", "bots_delivery_get", "bots_delivery_cancel", "schedule_wakeup", "ops_list_operations",
    "ops_approvals_list", "ops_approvals_get", "self_house"]) {
    assert.ok(toolResultRendererId(`mcp__bawthub__${name}`), name);
  }
  assert.equal(toolResultRendererId("ScheduleWakeup"), undefined);
});

test("TASK-2620 control tools summarize the collapsed headers", () => {
  assert.equal(toolResultSummary(call("bots_deliveries_list", DELIVERIES)), "2 deliveries · 1 in flight");
  assert.equal(toolResultSummary(call("bots_deliveries_list", text({ deliveries: [], total: 0 }))), "No deliveries");
  assert.equal(toolResultSummary(call("bots_delivery_get", DELIVERY)), "author-bot → gate-bot · Delivered · TASK-105");
  assert.equal(toolResultSummary(call("schedule_wakeup", WAKEUP, { action: "create" })), "Active · Check CI result · TASK-75");
  assert.equal(toolResultSummary(call("schedule_wakeup", wrapped({ wakeups: [] }), { action: "list" })), "No wake-ups");
  assert.equal(toolResultSummary(call("ops_list_operations", OPERATION)), "llm-bawt.restart-app · medium risk");
  assert.equal(toolResultSummary(call("ops_list_operations", OPERATIONS)), "2 operations");
  assert.equal(toolResultSummary(call("ops_approvals_list", wrapped({ data: [APPROVAL] }))), "1 approval pending");
  assert.equal(toolResultSummary(call("ops_approvals_get", wrapped({ ...APPROVAL, status: "pending" }))), "llm-bawt.restart-bridge · Pending · by build-bot");
  assert.equal(toolResultSummary(call("ops_approvals_list", wrapped({ error: "grant_required", message: "this bot doesn't hold the approve_ops grant" }))),
    "this bot doesn't hold the approve_ops grant");
  assert.equal(toolResultSummary(call("self_house", wrapped({ bot: "backup-bot", house: "h1", changed: true, effective: "next turn", preview_host: "https://h1.example.com" }))),
    "House h1 · moved");
  const house = (result: object) => toolResultSummary(call("self_house", wrapped({ bot: "backup-bot", house: "h1", ...result })));
  assert.equal(house({ changed: true, pinned: true, pin_changed: true }), "House h1 · moved and pinned");
  assert.equal(house({ changed: false, pinned: true, pin_changed: true }), "House h1 · pinned");
  assert.equal(house({ changed: false, pinned: false, pin_changed: true }), "House h1 · unpinned");
  assert.equal(house({ changed: false, pinned: true }), "House h1 · unchanged");
});

test("TASK-2620 control tools render rows of the actual things, not a JSON tree", () => {
  const list = html(call("bots_deliveries_list", DELIVERIES));
  assert.equal(list.match(/data-delivery-id=/g)?.length, 2);
  assert.match(list, /Dispatching/);
  assert.match(list, /option A was chosen/);
  assert.doesNotMatch(list, /Generic fallback/);

  const reminder = html(call("bots_deliveries_list", text({ total: 1, deliveries: [
    { delivery_id: "delivery-1", status: "DELIVERED", sender_bot_id: "scheduler:658c2242a68d", target_bot_id: "build-bot" }] })));
  assert.match(reminder, />Scheduled</);
  assert.doesNotMatch(reminder, /scheduler:/);

  assert.match(html(call("ops_list_operations", OPERATION)), /expected_runtime_sha<\/span>.*required/);
  assert.match(html(call("ops_approvals_list", wrapped({ data: [APPROVAL] }))), /agent-harness-bridge/);
  assert.match(html(call("schedule_wakeup", WAKEUP, { action: "create" })), /Check CI result/);
  assert.match(html(call("self_house", wrapped({ bot: "backup-bot", house: "h1", changed: true }))), /Moved/);
  assert.match(html(call("self_house", wrapped({ bot: "backup-bot", house: "h1", changed: false, pinned: false, pin_changed: true }))), /Unpinned/);
});

test("TASK-2620 control tools fall back to the generic body for a cut or unexpected result", () => {
  const cut = call("bots_deliveries_list", [{ type: "text", text: '{"deliveries":[{"delivery_id":"delivery-28' }]);
  assert.equal(toolResultSummary(cut), null);
  assert.match(html(cut), /Generic fallback/);
  assert.equal(toolResultSummary({ ...call("bots_delivery_get", "access_denied"), error: true }), null);
});
