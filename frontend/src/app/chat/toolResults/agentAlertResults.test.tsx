/**
 * TASK-11 batch 2: quiesce acks, context health/reset, sessions, self_*,
 * tool_calls, activity, initiative state, monitors and notifications.
 * Fixtures are real tool_call_records results (trimmed, private text
 * scrubbed), in the envelope each tool actually returned.
 */

import React from "react";
import assert from "node:assert/strict";
import test from "node:test";
import { TOOL_RESULT_BODIES, toolResultRendererId } from "./registry";
import { toolResultSummary } from "./summaries";
import { readableResultRequest } from "./readableResultRequest";
import { call, markup } from "./testRender";

const text = (value: unknown) => [{ type: "text", text: JSON.stringify(value) }];
const wrapped = (value: unknown) => ({ result: value });

function html(c: ReturnType<typeof call>, expanded = true): string {
  const Body = TOOL_RESULT_BODIES[toolResultRendererId(c.name)!];
  return markup(<Body call={c} expanded={expanded} fallback={<p>Generic fallback</p>} />);
}

const QUIESCE_ARGS = { status: "stopping", note: "Work saved. Ending turn; resume with the baseline checks." };

const HEALTH = text({
  bot_id: "build-bot", user_id: "user-1", session_id: "f68ecbc4-c766-5c4f-a595-3bfda3a1189c", backend: "agent-harness", state: "healthy",
  resident_prompt_tokens: 97107, resident_source: "sdk_context", effective_ceiling_tokens: 200000, ceiling_source: "provider",
  configured_ceiling_tokens: 272000, provider_ceiling_tokens: 200000, ceiling_disagreement: true, remaining_tokens: 102893,
  usage_ratio: 0.485535, warning_ratio: 0.75, critical_ratio: 0.9,
});

const RESET_SKIPPED = text({
  success: false, status_code: 409,
  error: { outcome: "skipped", stage: "admission", delivery_id: null, turn_id: null, reason: "target has active or reserved work" },
});
const RESET_ARGS = { bot_id: "build-bot", session_policy: "reset_retain_history", reason: "Live verification of the reset receipt" };

const SESSION = {
  id: "fa0ca26e-803c-54ff-9dd3-ec5978fc28e7", bot_id: "backup-bot", user_id: "user-1", started_at: "2026-11-02T22:56:23.444500",
  ended_at: null, archived_at: null, status: "active",
  session_metadata: { title: "Message from another bot: service health…", continuity: { model: "example-model@example", approx_tokens: 11639, message_count: 74 } },
};

const SWITCH = text({
  bot_id: "review-bot", action: "switch", switched: true, changed: true,
  previous: { endpoint_id: 2150, model: "model-a", harness: "proxy-harness", agent_backend: "agent-harness" },
  current: { endpoint_id: 2169, model: "model-b", harness: "agent-harness", agent_backend: "agent-harness" },
  changed_by: "coord-bot", note: "Applies from the next turn; this in-flight turn keeps its model.",
});

const TAIL = text({
  messages: [
    { role: "user", content: "Check the range and ship it.", timestamp: "2026-11-24T21:10:00Z" },
    { role: "assistant", content: "Checking the range now. CI on the tip is still running, so I'm holding the shared tree.", timestamp: "2026-11-24T21:12:00Z" },
  ],
  total_available: 412,
});

const CALLS = wrapped(JSON.stringify({
  status: "ok",
  turns: [{ bot: "build-bot", turn_id: "turn-delivery-4dded2da", calls: [
    { id: 636106, at: "2026-11-20T18:44:22.093230+00:00", tool: "Bash", args: { value: { command: "python3 - <<'E'\np='tests/test_example.py'…" }, truncated: true, total_chars: 1863 },
      is_error: null, duration_ms: null, approval: null },
    { id: 636105, at: "2026-11-20T18:44:12.024820+00:00", tool: "mcp__bawthub__tasks_get", args: { value: { task_id: "TASK-46" } },
      is_error: false, duration_ms: 727.47, approval: null },
  ] }],
}));

const ACTIVITY = text({
  activities: [
    { id: "cmwbs0o0305910mojv30q30ek", type: "task.status_changed", actorType: "user", actorId: null,
      meta: { to: "WAITING", from: "IN_PROGRESS", waitingOn: "RELEASE" }, createdAt: "2026-11-11T07:07:13.155Z", task: "TASK-89" },
    { id: "cmwbrhe0r058j0mojmvg81se5", type: "task.review_added", actorType: "bot", actorId: "check-bot",
      meta: { stage: "IMPLEMENTATION", verdict: "APPROVE", findings: 0 }, createdAt: "2026-11-11T06:52:13.755Z", task: "TASK-89" },
  ],
  total: 2, limit: 3, offset: 0,
});

const INITIATIVE = text({ state: {
  taskId: "cmwlp3ddl000w0mn0m88i284t", objective: "Hold/resume verification", acceptanceCriteria: "Hold and resume succeed; delete fixture",
  currentTaskRef: "TASK-27", nextAction: "hold then resume", completedEvidence: [], blockers: [], pendingCallbacks: [],
  unresolvedUncertainty: null, generation: 0, leaseOwner: "helper-bot", leaseExpiresAt: "2026-11-18T05:45:35.914Z",
} });

const MONITORS = text({ monitors: [
  { id: "m1", slug: "core.internals", name: "Backend internals", group: "Core", kind: "http", target: "{llm}/v1/health/checks", enabled: true, critical: true, status: "ok", reason: null },
  { id: "m2", slug: "voice.tts", name: "TTS", group: "Voice", kind: "service", target: "example.tts", enabled: true, critical: true, status: "down", reason: "container stopped" },
] });

const MONITOR_TEST = text({
  id: "m3", slug: "home.solar-collector", name: "Solar collector", group: "Home", kind: "http", critical: false, status: "ok",
  reason: null, latencyMs: 2, since: "2026-11-19T07:40:03.687Z", sinceAtLeast: false,
});

const NOTIFY_ARGS = { bot_id: "coord-bot", title: "Service restarted", message: "The restart worked and is verified.", urgency: "normal" };

test("TASK-2620 batch 2 tools route through the registry", () => {
  for (const name of [
    "ops_quiesce_ack", "agent_context_health", "agent_context_reset", "sessions_get", "sessions_get_active", "sessions_list", "sessions_rotate",
    "self_model", "self_system_prompt", "self_tail", "self_recap", "tool_calls", "activity_get", "initiative_state",
    "monitors_list", "monitors_test", "monitors_upsert", "notifications_list", "notify_user",
  ]) {
    const id = toolResultRendererId(`mcp__bawthub__${name}`);
    assert.ok(id, `${name} has a renderer`);
    assert.equal(typeof TOOL_RESULT_BODIES[id!], "function");
  }
});

test("TASK-2620 batch 2 tools summarize the collapsed headers", () => {
  assert.equal(toolResultSummary(call("ops_quiesce_ack", text({ recorded: true, gate_id: 105 }), QUIESCE_ARGS)), "Stopping · gate 105");
  assert.equal(toolResultSummary(call("ops_quiesce_ack", text({ recorded: false }), QUIESCE_ARGS)), "Not recorded");
  assert.equal(toolResultSummary(call("agent_context_health", HEALTH, { bot_id: "build-bot" })), "build-bot · Healthy · 49% of 200k");
  assert.equal(toolResultSummary(call("agent_context_reset", RESET_SKIPPED, RESET_ARGS)), "build-bot · Skipped: target has active or reserved work");
  assert.equal(toolResultSummary(call("sessions_list", wrapped([SESSION]), { bot_id: "backup-bot" })), "1 session");
  assert.equal(toolResultSummary(call("sessions_rotate", wrapped("3031e4de-673d-5bda-a2a8-9474aa6d4044"), { bot_id: "check-bot" })), "New session 3031e4de");
  assert.equal(toolResultSummary(call("self_model", SWITCH, { bot_id: "review-bot", action: "switch", endpoint_id: 2169 })), "review-bot · model-a → model-b");
  assert.equal(toolResultSummary(call("self_tail", TAIL, { bot_id: "gate-bot", count: 2 })), "gate-bot · last 2 messages");
  assert.equal(toolResultSummary(call("self_recap", text({ recap: "**1. MISSION**\nEvaluate the widget behaviour." }), { bot_id: "coord-bot", hours: 6 })), "coord-bot · Recap · last 6 h");
  assert.equal(toolResultSummary(call("tool_calls", CALLS, { bot: "build-bot" })), "2 calls in 1 turn");
  assert.equal(toolResultSummary(call("tool_calls", wrapped(JSON.stringify({ status: "unavailable", reason: "invalid_request" })))), "Unavailable: Invalid request");
  assert.equal(toolResultSummary(call("activity_get", ACTIVITY, { task_id: "TASK-89" })), "2 events · TASK-89");
  assert.equal(toolResultSummary(call("activity_get", text({ activities: [], total: 0, limit: 15, offset: 0 }))), "No activity");
  assert.equal(toolResultSummary(call("initiative_state", INITIATIVE, { action: "resume", task_id: "TASK-27" })), "Resume · TASK-27 · generation 0 · lease helper-bot");
  assert.equal(toolResultSummary(call("initiative_state", text({ error: "Initiative or task not found", status: 404 }), { action: "get" })), "Initiative or task not found");
  assert.equal(toolResultSummary(call("monitors_list", MONITORS)), "2 monitors · 1 down");
  assert.equal(toolResultSummary(call("monitors_test", MONITOR_TEST, { monitor: "home.solar-collector" })), "home.solar-collector · OK");
  assert.equal(toolResultSummary(call("notifications_list", text({ items: [] }))), "No notifications");
  assert.equal(toolResultSummary(call("notifications_list", text({ error: "HTTP 404" }))), "Couldn't list: HTTP 404");
  assert.equal(toolResultSummary(call("notify_user", text({ result: "sent", id: "n1", services: { push: "ok" } }), NOTIFY_ARGS)), "Sent · Service restarted");
  assert.equal(toolResultSummary(call("notify_user", text({ result: "suppressed:rate_limit", id: "n2" }), NOTIFY_ARGS)), "Suppressed: rate limit · Service restarted");
});

test("TASK-2620 batch 2 tools render the data, not a JSON tree", () => {
  const health = html(call("agent_context_health", HEALTH, { bot_id: "build-bot" }));
  assert.match(health, /49% used/);
  assert.match(health, /200,000 tokens/);
  assert.match(html(call("agent_context_reset", RESET_SKIPPED, RESET_ARGS)), /target has active or reserved work/);
  assert.match(html(call("sessions_list", wrapped([SESSION]), { bot_id: "backup-bot" })), /74 messages seeded/);
  assert.match(html(call("self_model", SWITCH, { action: "switch" })), /model-a[\s\S]*model-b/);
  assert.match(html(call("self_tail", TAIL, { bot_id: "gate-bot" })), /holding the shared tree/);
  const calls = html(call("tool_calls", CALLS, { bot: "build-bot" }));
  assert.match(calls, /tasks_get/);
  assert.match(calls, /2 calls/);
  assert.match(html(call("activity_get", ACTIVITY)), /data-activity-id="cmwbs0o0305910mojv30q30ek"/);
  assert.match(html(call("initiative_state", INITIATIVE, { action: "resume" })), /hold then resume/);
  const monitors = html(call("monitors_list", MONITORS));
  assert.match(monitors, /container stopped/);
  assert.match(monitors, /data-monitor="voice.tts"/);
  assert.match(html(call("monitors_test", MONITOR_TEST)), /2 ms/);
  assert.match(html(call("notify_user", text({ result: "suppressed:rate_limit", id: "n2" }), NOTIFY_ARGS)), />Suppressed<[\s\S]*Rate limit/);
  assert.match(html(call("notify_user", text({ result: "sent", id: "n1", services: { push: "ok" } }), NOTIFY_ARGS)), /restart worked and is verified/);
  assert.match(html(call("ops_quiesce_ack", text({ recorded: true, gate_id: 105 }), QUIESCE_ARGS)), /Recorded on gate 105/);
  for (const body of [health, calls, monitors]) assert.doesNotMatch(body, /Generic fallback/);
});

test("TASK-2620 batch 2 tools fall back to the generic body for a cut or unexpected result", () => {
  const cut = call("agent_context_health", [{ type: "text", text: '{"bot_id":"build-bot","state":"heal' }]);
  assert.equal(toolResultSummary(cut), null);
  assert.match(html(cut), /Generic fallback/);
  assert.match(html(call("monitors_list", text({ unexpected: true }))), /Generic fallback/);
  assert.equal(toolResultSummary({ ...call("notify_user", "refused", NOTIFY_ARGS), error: true }), null);
});

test("TASK-2620 request one-liners name the public arguments only", () => {
  assert.deepEqual(readableResultRequest({ name: "mcp__bawthub__bots_deliveries_list", arguments: { target_bot_id: "build-bot", active_only: true } }), {
    action: "List bot deliveries", fields: [{ label: "To", value: "build-bot" }, { label: "Active only", value: "Yes" }],
  });
  assert.deepEqual(readableResultRequest({ name: "mcp__bawthub__bots_deliveries_list", arguments: { sender_bot_id: "scheduler:658c2242a68d" } })?.fields,
    [{ label: "From", value: "Scheduled" }]);
  assert.deepEqual(readableResultRequest({ name: "mcp__bawthub__notify_user", arguments: { ...NOTIFY_ARGS, link: "https://example.com/x", dedupe_key: "k" } }), {
    action: "Notify the user", fields: [{ label: "Title", value: "Service restarted" }, { label: "Bot", value: "coord-bot" }, { label: "Urgency", value: "Normal" }],
  });
  assert.deepEqual(readableResultRequest({ name: "mcp__bawthub__schedule_wakeup", arguments: { action: "create", label: "CI result", in_minutes: 10, task_id: "TASK-1" } })?.fields.map((f) => f.label),
    ["Action", "Label", "In minutes", "Task"]);
});
