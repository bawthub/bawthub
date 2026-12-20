/**
 * TASK-2620 review round 1: each failure scenario from the review, in the
 * shape the producer returns (llm-bawt MCP tools and the BawtHub routes they
 * proxy). Neutral sample bots, hosts and tasks only.
 */

import React from "react";
import assert from "node:assert/strict";
import test from "node:test";
import { TOOL_RESULT_BODIES, toolResultRendererId } from "./registry";
import { toolResultSummary } from "./summaries";
import { readableResultRequest } from "./readableResultRequest";
import { call, markup } from "./testRender";

const text = (value: unknown) => [{ type: "text", text: JSON.stringify(value) }];

function html(c: ReturnType<typeof call>, expanded = true): string {
  const Body = TOOL_RESULT_BODIES[toolResultRendererId(c.name)!];
  return markup(<Body call={c} expanded={expanded} fallback={<p>Generic fallback</p>} />);
}

test("a refused model switch never reads as switched", () => {
  const refused = call("self_model", text({
    bot_id: "fixture-bot", action: "switch", current: { endpoint_id: 1, model: "model-a" }, switched: false,
    error: "continue_prompt needs a trusted current-turn context",
  }), { action: "switch", endpoint_id: 2 });
  assert.equal(toolResultSummary(refused), "fixture-bot · Switch refused: continue_prompt needs a trusted current-turn context");
  const body = html(refused);
  assert.match(body, />Refused</);
  assert.doesNotMatch(body, />Switched</);
  assert.match(body, /trusted current-turn context/);

  const rejected = call("self_model", text({
    bot_id: "fixture-bot", action: "switch", previous: { endpoint_id: 1, model: "model-a" }, switched: false, error: "Switch rejected (conflict): busy",
  }));
  assert.equal(toolResultSummary(rejected), "fixture-bot · Switch refused: Switch rejected (conflict): busy");
  assert.match(html(rejected), /model-a[\s\S]*>Refused</);

  const continueFailed = call("self_model", text({
    bot_id: "fixture-bot", action: "switch", switched: true, changed: true,
    previous: { endpoint_id: 1, model: "model-a" }, current: { endpoint_id: 2, model: "model-b" },
    continue: { queued: false, error: "target is busy" },
  }));
  assert.equal(toolResultSummary(continueFailed), "fixture-bot · model-a → model-b · continue refused");
  assert.match(html(continueFailed), /Follow-up turn not queued: target is busy/);
});

test("a held or deferred initiative shows its pause, not a ready next action", () => {
  const held = call("initiative_state", text({ state: {
    objective: "Ship the widget", nextAction: "Deploy", currentTaskRef: "TASK-11", generation: 3,
    heldAt: "2026-11-20T10:00:00Z", heldBy: "fixture-bot", holdReason: "retry cap", completedEvidence: [], blockers: [], pendingCallbacks: [],
  } }), { action: "get" });
  assert.equal(toolResultSummary(held), "Get · held · TASK-11 · generation 3");
  const body = html(held);
  assert.match(body, />Held</);
  assert.match(body, /retry cap/);
  assert.match(body, /Next \(paused\)/);

  const deferred = call("initiative_state", text({ error: "Initiative is deferred", status: 429, code: "deferred", deferReason: "quota", deferUntil: "2026-11-21T00:00:00Z" }), { action: "acquire" });
  assert.equal(toolResultSummary(deferred), "Deferred: quota · Initiative is deferred");
  assert.match(html(deferred), /Deferred: quota/);
});

test("self_house list renders the caller and each house", () => {
  const list = call("self_house", text({
    you: { bot: "fixture-bot", house: null, eligible: true }, pool_configured: true,
    houses: [
      { house: "h1", configured: true, harness: "agent-harness", live: ["agent-harness"], tenants: [], status: "free", preview_host: "https://h1.example.com", preview: null },
      { house: "h2", configured: true, harness: "agent-harness", live: [], tenants: [{ bot: "other-bot", pinned: true }], status: "occupied",
        preview: { up: true, checkout: "/work/h2", repo: "example", branch: "other-bot/TASK-12-widget", commit: "0123456789abcdef", task: "TASK-12" } },
    ],
  }), {});
  assert.equal(toolResultSummary(list), "On shared dev · 2 houses · 1 free");
  const body = html(list);
  assert.match(body, /data-house="h1"/);
  assert.match(body, /other-bot\/TASK-12-widget/);
  assert.match(body, /pinned/);
  assert.doesNotMatch(body, /Generic fallback/);

  const refused = call("self_house", text({ error: "no_free_house", message: "Every house is taken." }), { action: "move_in" });
  assert.equal(toolResultSummary(refused), "Refused: Every house is taken.");
});

test("an unrecognized list row falls back instead of reading as empty or partial", () => {
  const steering = call("bots_deliveries_list", text({ deliveries: [{ status: "STEERING" }], total: 1 }));
  assert.equal(toolResultSummary(steering), null);
  assert.match(html(steering), /Generic fallback/);
  const mixed = call("monitors_list", text({ monitors: [{ slug: "a.check", status: "ok" }, { name: "no slug" }] }));
  assert.equal(toolResultSummary(mixed), null);
  assert.match(html(mixed), /Generic fallback/);
});

test("a list with one bad row never shows a single good row as the whole result", () => {
  const session = { id: "3031e4de-673d-5bda-a2a8-9474aa6d4044", bot_id: "fixture-bot", status: "active", started_at: "2026-11-20T10:00:00Z", ended_at: null,
    session_metadata: { title: "Widget work" } };
  for (const result of [{ result: [session, { unexpected: "incomplete" }] }, text([session, { unexpected: "incomplete" }])]) {
    const c = call("sessions_list", result);
    assert.equal(toolResultSummary(c), null);
    assert.match(html(c), /Generic fallback/);
  }
  assert.equal(toolResultSummary(call("sessions_list", text([session]))), "1 session");
  assert.equal(toolResultSummary(call("sessions_list", text([]))), "No sessions");

  const approval = { request_id: "appr-1", operation: "service.restart", status: "pending", requested_by: "fixture-bot", created_at: "2026-11-20T10:00:00Z" };
  const mixed = call("ops_approvals_list", text({ data: [approval, { unexpected: "incomplete" }] }));
  assert.equal(toolResultSummary(mixed), null);
  assert.match(html(mixed), /Generic fallback/);
  assert.equal(toolResultSummary(call("ops_approvals_list", text({ data: [approval] }))), "1 approval pending");
});

test("steering deliveries count as in flight", () => {
  const list = call("bots_deliveries_list", text({ deliveries: [{ delivery_id: "d1", status: "STEERING", sender_bot_id: "a-bot", target_bot_id: "b-bot" }], total: 1 }));
  assert.equal(toolResultSummary(list), "1 delivery · 1 in flight");
});

test("routing, forwarding, compaction, mute and session scalars have readable cards", () => {
  const routed = call("bots_route_message", text({
    route_id: "r1", author: { entity_type: "user", entity_id: "user-1" }, selected_bot_id: "fixture-bot", session_policy: "continue", scope: "personal",
    delivery_id: "delivery-9", state: "queued", reason: "Most recently active compatible bot", duplicate: false, delivery_status: "QUEUED", dispatched: true,
  }));
  assert.equal(toolResultSummary(routed), "Routed to fixture-bot · Queued");
  assert.doesNotMatch(html(routed), /Delivery delivery-9/, "delivery IDs stay in Raw (TASK-3605)");
  const notRouted = call("bots_route_message", text({ state: "not_routed", error: "No opted-in compatible candidates", dispatched: false }));
  assert.equal(toolResultSummary(notRouted), "Not routed: No opted-in compatible candidates");

  const forwarded = call("self_fwd", text({ success: true, sender: "a-bot", target: "b-bot", forwarded: 10, total_available: 40, truncated: false, wait_for_reply: false,
    send_result: { delivery_id: "delivery-3", status: "QUEUED", success: true } }));
  assert.equal(toolResultSummary(forwarded), "Forwarded 10 of 40 messages · a-bot → b-bot");
  assert.equal(toolResultSummary(call("self_fwd", text({ success: false, sender: "a-bot", target: "b-bot", forwarded: 0, error: "no messages" }))),
    "Not forwarded: no messages · a-bot → b-bot");

  const compact = call("agent_context_compact", text({ delivery_id: "delivery-4", status: "QUEUED", target_bot_id: "fixture-bot", message_kind: "CONTEXT_MAINTENANCE",
    success: true, queued: true, delivery: "when_idle", note: "Runs when the bot is idle." }));
  assert.equal(toolResultSummary(compact), "Compact fixture-bot · Queued");
  assert.equal(toolResultSummary(call("agent_context_compact", text({ success: false, error: "bot has no agent session" }))), "Not compacted: bot has no agent session");

  const muted = call("monitors_mute", text({ check: { id: "m1", slug: "voice.tts", name: "TTS", config: { mutedUntil: "2026-11-25T08:00:00Z" }, enabled: true, critical: true } }), { monitor: "voice.tts", minutes: 60 });
  assert.equal(toolResultSummary(muted), "Muted voice.tts");
  assert.match(html(muted), /muted until/);
  assert.equal(toolResultSummary(call("monitors_mute", text({ error: "no monitor 'x'" }))), "Failed: no monitor 'x'");

  assert.equal(toolResultSummary(call("sessions_close", { result: true })), "Session closed");
  assert.equal(toolResultSummary(call("sessions_close", [{ type: "text", text: "false" }])), "No session changed");
  assert.equal(toolResultSummary(call("sessions_get_or_create_active", { result: "3031e4de-673d-5bda-a2a8-9474aa6d4044" })), "Active session 3031e4de");
});

test("approval receipts show admission and run state apart from the decision", () => {
  const approved = call("ops_approval_resolve", text({ request_id: "appr-1", status: "approved", resolved_by: null, resolved_by_bot: "fixture-bot",
    reason: "ok", awaiting_admission: true, execution_state: "pending" }), { request_id: "appr-1", decision: "approve" });
  assert.equal(toolResultSummary(approved), "Approved · awaiting admission · run pending");
  assert.match(html(approved), /Awaiting admission/);
  const already = call("ops_approval_resolve", text({ error: "already_resolved", message: "This request was already resolved.", request_id: "appr-1",
    status: "denied", resolved_by: null, resolved_by_bot: "other-bot", reason: "no", awaiting_admission: false, execution_state: "not_applicable" }));
  assert.equal(toolResultSummary(already), "Already resolved · Denied");
  assert.match(html(already), /already resolved/);
});

test("notify_user does not echo the request-only link", () => {
  const body = html(call("notify_user", text({ result: "sent", id: "n1" }), { title: "Ready", message: "The widget is ready.", link: "https://example.com/x?token=abc" }));
  assert.doesNotMatch(body.slice(body.indexOf('data-tool-response="1"'), body.indexOf('data-tool-request="1"')), /example\.com/);
});

test("tool_calls shows a normal no-match and an unreadable stored result", () => {
  const none = call("tool_calls", { result: JSON.stringify({ status: "no_match", turns: [], next: null, scrubbing: "best_effort", partial_turns: true }) });
  assert.equal(toolResultSummary(none), "No matching calls");
  assert.match(html(none), /No calls match/);
  const unreadable = call("tool_calls", { result: JSON.stringify({ status: "ok", bot: "fixture-bot", turn_id: "t1",
    call: { id: 5, at: "2026-11-20T10:00:00Z", tool: "Read", args: { value: { file_path: "/tmp/x" } }, is_error: false, duration_ms: 12 },
    result: { status: "unavailable", reason: "integrity_mismatch" } }) });
  assert.equal(toolResultSummary(unreadable), "Read · fixture-bot · 12 ms · result unavailable");
  assert.match(html(unreadable), /Stored result unavailable: Integrity mismatch/);
});

test("request one-liners name the wake-up being cancelled and the monitor being saved", () => {
  assert.deepEqual(readableResultRequest({ name: "mcp__bawthub__schedule_wakeup", arguments: { action: "cancel", schedule_id: "w-1" } })?.fields,
    [{ label: "Action", value: "Cancel" }, { label: "Wake-up", value: "w-1" }]);
  assert.deepEqual(readableResultRequest({ name: "mcp__bawthub__monitors_upsert", arguments: { monitor: "a.check", definition: { enabled: true } } })?.fields,
    [{ label: "Monitor", value: "a.check" }]);
});
