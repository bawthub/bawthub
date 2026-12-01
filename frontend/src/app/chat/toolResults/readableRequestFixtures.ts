// Synthetic arguments and result shapes only. Never dispatch these calls.
import type { ToolActivityCall } from "../activity/agentActivity";

export const LONG_REQUEST = "Find the previous decision about the widget preview and the full range of cases that were checked.\n\n"
  + "Include the follow-up explaining how the view behaves when a tool returns fewer rows than requested. "
  + "A long unbroken reference must wrap too: widget-" + "0123456789".repeat(11) + "-END-OF-REQUEST";
const longTarget = "fixture-" + "0123456789".repeat(11) + "-END-OF-TARGET";
const task = { shortId: "TASK-11", title: "Widget preview decision", status: "IN_PROGRESS" };
const item = { id: "item-1", objective: "Verify the widget", status: "active", revision: 2 };
const anchor = { bot: "fixture-bot", id: "m1", session: "s1", speaker: "user", content: "Widget preview looks good." };
const job = { job_id: "job-1", operation: "fixture.inspect", state: "succeeded", terminal: true };

type Example = readonly [name: string, args: Record<string, unknown>, result: unknown, label: string, value: string];
const examples: readonly Example[] = [
  ["context_recall", { query: LONG_REQUEST, sources: ["messages", "tool_evidence"], task_ids: ["TASK-11"], output_tokens: 800 },
    { status: "ok", findings: [{ source: "messages", id: "m1", quote: "Widget preview looks good." }], coverage: {} }, "Question", LONG_REQUEST],
  ["tasks_board", { q: LONG_REQUEST, updated: "7d", bot: "fixture-bot", waiting: "RELEASE", rows: "all", limit: 8 },
    { lanes: [{ id: "doing", label: "Doing", shown: 1, rows: [task] }] }, "Search", LONG_REQUEST],
  ["tasks_list", { q: LONG_REQUEST, status: "IN_PROGRESS", focused: true, archived: false }, { tasks: [task] }, "Search", LONG_REQUEST],
  ["tasks_search_semantic", { query: LONG_REQUEST, limit: 6 }, { mode: "semantic", results: [{ ...task, score: 0.9 }] }, "Search", LONG_REQUEST],
  ["tasks_get", { task_id: "TASK-11", path: `/task/${longTarget}`, offset: 80 },
    { ...task, description: "Check the widget preview." }, "Section", `/task/${longTarget}`],
  ["tasks_get_context", { task_id: "TASK-11", path: `/task/${longTarget}`, max_chars: 2300 },
    "# TASK-11 — Widget preview decision\n\n**Status:** IN_PROGRESS", "Section", `/task/${longTarget}`],
  ["working_memory_list", { include_archived: true }, { items: [item] }, "Include archived items", "Yes"],
  ["working_memory_create", { objective: LONG_REQUEST, next_action: "Check the preview", status: "active" }, { item, replayed: false }, "Objective", LONG_REQUEST],
  ["working_memory_update", { item_id: "item-1", expected_revision: 1, checkpoint: LONG_REQUEST, clear: ["priority"] }, { item, changed: true }, "Checkpoint", LONG_REQUEST],
  ["messages_find", { query: LONG_REQUEST, bot: "fixture-bot", since: "7d", speaker: "user" },
    { status: "ok", rung: "words", best: [{ ...anchor, snippet: anchor.content }], latest: [] }, "Search", LONG_REQUEST],
  ["messages_context", { id: "m1", bot: "fixture-bot", focus: [LONG_REQUEST], before: 0, after: 2 },
    { status: "ok", anchor, neighbors: { before: [], after: [] } }, "Focus terms", LONG_REQUEST],
  ["messages_get_by_id", { message_id: longTarget, bot_id: "fixture-bot", after: 2 },
    { message: { id: "m1", role: "user", content: anchor.content }, before: [], after: [] }, "Message", longTarget],
  ["ops_run", { operation: longTarget, args: { password: "[REDACTED]" } }, job, "Operation", longTarget],
  ["ops_job_status", { job_id: longTarget, output_tail_bytes: 350 }, job, "Job", longTarget],
  ["bots_list_available", { tag: longTarget, capability: "review", location: "house", include_state: false },
    [{ slug: "fixture-bot", name: "Fixture Bot" }], "Tag", longTarget],
  ["ToolSearch", { query: LONG_REQUEST, max_results: 4 }, [{ type: "tool_reference", tool_name: "mcp__example__fixture" }], "Search", LONG_REQUEST],
  // TASK-2622
  ["browser_navigate", { url: `https://example.com/${longTarget}` },
    "### Page\n- Page URL: https://example.com/\n- Page Title: Example", "Address", `https://example.com/${longTarget}`],
  ["web_search", { query: LONG_REQUEST, max_results: 3 },
    { query: "widget", results: [{ title: "Widget", url: "https://example.com/widget" }] }, "Search", LONG_REQUEST],
  ["x_search", { query: LONG_REQUEST, max_results: 5 }, { query: "widget", provider: "x", results: [{ text: "Widget", url: "https://x.com/i/status/1" }] }, "Search", LONG_REQUEST],
  ["md", { url: `https://example.com/${longTarget}` }, { url: "https://example.com/", markdown: "# Widget" }, "Address", `https://example.com/${longTarget}`],
  ["memory_search", { query: LONG_REQUEST, n_results: 5 }, { result: [{ id: "mem-1", content: "Widget preview passed." }] }, "Search", LONG_REQUEST],
  ["memory_store", { content: LONG_REQUEST, tags: ["widget"] }, { id: "mem-1", content: "Widget preview passed." }, "Memory", LONG_REQUEST],
  ["attachment_get", { ref: longTarget }, { ref: "TASK-11", images: 1, items: [{ ref: "/api/chat/uploads/ma_01FIXTURE", bytes: 10 }] }, "Attachment", longTarget],
  ["speech_generate", { text: LONG_REQUEST, voice: "voice-a" }, { asset_id: "ma_01FIXTURE", voice: "voice-a", duration_seconds: 1.2 }, "Text", LONG_REQUEST],
  ["generate_image", { prompt: LONG_REQUEST }, { asset_id: "ma_01FIXTURE", prompt: "Widget" }, "Prompt", LONG_REQUEST],
  ["media_lookup", { query: LONG_REQUEST, kind: "movie" }, { query: "widget", results: [], errors: {} }, "Search", LONG_REQUEST],
  ["media_pipeline_status", { query: LONG_REQUEST }, { query: "widget", stage: "not_found", library: [], queue: {}, errors: {} }, "Title", LONG_REQUEST],
  ["media_queue", { limit_per_service: 3 }, { sonarr: { total: 0, items: [] }, radarr: null, errors: {} }, "Items per service", "3"],
  ["media_history", { kind: longTarget }, { sonarr: [], radarr: null, errors: {} }, "Kind", longTarget],
  ["media_library_stats", { note: "unused" }, { series: { total: 1 }, movies: { total: 2 }, errors: {} }, "", ""],
  ["media_add", { query: LONG_REQUEST, kind: "movie" }, { success: true, kind: "movie", title: "Widget" }, "Title", LONG_REQUEST],
  ["home_audio_devices", {}, { devices: [] }, "", ""],
  ["home_audio_enqueue", { target: "media_player.room", text: LONG_REQUEST },
    { id: "job-1", status: "queued", request: { target: "media_player.room", text: "Widget" } }, "Text", LONG_REQUEST],
  ["profile", { action: "get", entity_type: "bot", entity_id: longTarget }, { result: "No profile data found." }, "Profile", longTarget],
  ["memory_list_sources", {}, { result: [{ source: "fixture-bot", memory_count: 1 }] }, "", ""],
  ["bots_deliveries_list", { target_bot_id: longTarget, active_only: true },
    { deliveries: [{ delivery_id: "delivery-1", status: "DELIVERED", sender_bot_id: "fixture-bot", target_bot_id: "other-bot" }], total: 1 }, "To", longTarget],
  ["bots_delivery_get", { delivery_id: longTarget },
    { delivery_id: "delivery-1", status: "DELIVERED", sender_bot_id: "fixture-bot", target_bot_id: "other-bot" }, "Delivery", longTarget],
  ["schedule_wakeup", { action: "create", label: LONG_REQUEST, in_minutes: 10 },
    { id: "w1", bot_id: "fixture-bot", name: "wakeup:fixture-bot:1:Check CI", lifecycle: "active", next_run_at: "2026-11-07T12:10:00Z" }, "Label", LONG_REQUEST],
  ["ops_list_operations", { slug: longTarget }, { operations: [{ slug: "fixture.inspect", title: "Inspect", risk_level: "low" }] }, "Operation", longTarget],
  ["ops_approvals_get", { request_id: longTarget },
    { request_id: "appr-1", operation: "fixture.inspect", status: "pending", requested_by: "fixture-bot" }, "Request", longTarget],
  ["self_house", { action: "move_in", house: longTarget }, { bot: "fixture-bot", house: "h1", changed: true }, "House", longTarget],
  ["ops_quiesce_ack", { status: "stopping", note: LONG_REQUEST }, { recorded: true, gate_id: 7 }, "Note", LONG_REQUEST],
  ["agent_context_health", { bot_id: longTarget },
    { bot_id: "fixture-bot", state: "healthy", effective_ceiling_tokens: 200000, usage_ratio: 0.4 }, "Bot", longTarget],
  ["agent_context_reset", { bot_id: "fixture-bot", session_policy: "reset_retain_history", reason: LONG_REQUEST },
    { reset: true, old_session_id: "s1", new_session_id: "s2" }, "Reason", LONG_REQUEST],
  ["sessions_get", { session_id: longTarget }, { id: "s1", bot_id: "fixture-bot", status: "active", started_at: "2026-11-07T12:00:00Z" }, "Session", longTarget],
  ["self_model", { bot_id: longTarget, action: "view" }, { bot_id: "fixture-bot", action: "view", current: { model: "example-model" }, options: [] }, "Bot", longTarget],
  ["self_system_prompt", { bot_id: longTarget, action: "view" }, { bot_id: "fixture-bot", action: "view", system_prompt: "You are a fixture.", length: 18 }, "Bot", longTarget],
  ["self_tail", { bot_id: longTarget, count: 2 }, { messages: [{ role: "user", content: "Widget preview looks good." }], total_available: 1 }, "Bot", longTarget],
  ["self_recap", { bot_id: longTarget, hours: 6 }, { recap: "Checked the widget preview." }, "Bot", longTarget],
  ["tool_calls", { bot: "fixture-bot", tool_name: longTarget, errors_only: true },
    { status: "ok", turns: [{ bot: "fixture-bot", turn_id: "t1", calls: [{ id: 1, tool: "Read", at: "2026-11-07T12:00:00Z" }] }] }, "Tool", longTarget],
  ["activity_get", { task_id: longTarget, limit: 5 }, { activities: [], total: 0 }, "Task", longTarget],
  ["initiative_state", { action: "get", task_id: longTarget }, { state: { objective: "Verify the widget", nextAction: "Check the preview" } }, "Task", longTarget],
  ["monitors_test", { monitor: longTarget }, { slug: "fixture.check", status: "ok", latencyMs: 3 }, "Monitor", longTarget],
  ["notifications_list", { bot_id: longTarget, kind: "alert", limit: 5 }, { items: [] }, "Bot", longTarget],
  ["notify_user", { bot_id: "fixture-bot", title: LONG_REQUEST, message: "Widget preview is ready.", urgency: "normal" },
    { result: "sent", id: "n1" }, "Title", LONG_REQUEST],
  ["bots_route_message", { candidate_bot_ids: [longTarget], session_policy: "continue", message: "Check the widget." },
    { route_id: "r1", state: "queued", selected_bot_id: "fixture-bot", delivery_id: "delivery-1", reason: "Most recent", dispatched: true }, "Candidates", longTarget],
  ["self_fwd", { sender_bot_id: "fixture-bot", target_bot_id: longTarget, count: 5 },
    { success: true, sender: "fixture-bot", target: "other-bot", forwarded: 5, total_available: 40, truncated: false }, "To", longTarget],
  ["agent_context_compact", { bot_id: longTarget, idempotency_key: "k1" },
    { delivery_id: "delivery-2", status: "QUEUED", target_bot_id: "fixture-bot", success: true, queued: true }, "Bot", longTarget],
];

export const READABLE_REQUEST_EXAMPLES = examples.map(([name, args, result, label, value], index) => {
  const call: ToolActivityCall = {
    key: `fixture-call-${index}`, name: name === "ToolSearch" ? name : `mcp__example__${name}`,
    turnId: "fixture", messageId: "fixture", index, iteration: 1, createdAt: "2026-11-07T12:00:00Z",
    status: "completed", arguments: { request: args }, result,
  };
  return { name, call, label, value };
});
