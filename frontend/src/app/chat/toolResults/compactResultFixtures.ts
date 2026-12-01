/**
 * Captured from llm-bawt (TASK-2595): FULL_BOT is `tests/test_mcp_list_size_budget.py`
 * FULL_BOT; each compact row is `_compact_bot(...)` output at bca1f318
 * (`src/llm_bawt/mcp_server/inter_bot_tools.py`), run on that fixture and the
 * variants named. Re-capture when the backend shape changes.
 */
export const BACKEND_FULL_BOT = {
  slug: "fixture-coder", name: "Fixture Coder", bot_type: "agent",
  description: "Implements requested changes and verifies them end to end.",
  default_model: "fixture-model", agent_backend: "claude-code",
  tags: ["coder"], capabilities: ["implement"],
  model: "fixture-model@fixture-path", provider: "vendor-a",
  quota: "unknown", quota_checked_at: null, same_provider_as_caller: true,
  state: {
    turn: { kind: "executing", turn_id: "turn-0123456789abcdef", started_at: "2026-11-14T04:40:00+00:00",
      task: { task_ref: "TASK-1234", title: "A long representative task title for sizing", source: "association" } },
    last_turn: { turn_id: "turn-fedcba9876543210", ended_at: "2026-11-14T04:30:00+00:00", status: "completed", end_reason: "done",
      task: { task_ref: "TASK-1234", title: "A long representative task title for sizing", source: "association" } },
    queued_deliveries: { count: 2, oldest_at: "2026-11-14T04:41:00+00:00" },
    gated: false, gate: null, pending_approvals: 1,
    session: { id: "6a22871a-e177-5027-be43-c3fdb6c9998d", started_at: "2026-11-14T01:00:00+00:00",
      prompt_stale: { since: "2026-11-14T02:00:00+00:00", changed_at: "2026-11-14T02:00:00+00:00", sections: ["tags", "skills"] } },
    location: { runtime: "house", house: "h1", house_live: true },
    steerable: true,
  },
};

/** `_compact_bot(FULL_BOT)`: the default bots_list_available row. */
export const BACKEND_COMPACT_BOT = {
  slug: "fixture-coder", tags: ["coder"], capabilities: ["implement"],
  model: "fixture-model@fixture-path", provider: "vendor-a",
  turn: { kind: "executing", task: "TASK-1234", started_at: "2026-11-14T04:40:00+00:00" },
  last_turn: { ended_at: "2026-11-14T04:30:00+00:00", task: "TASK-1234" },
  queued: 2, pending_approvals: 1, location: "h1", prompt_stale: true,
};

/** FULL_BOT idle, nothing queued, steerable false, house h2 down (full and compact). */
export const BACKEND_FULL_IDLE_BOT = {
  ...BACKEND_FULL_BOT, slug: "fixture-idle",
  state: { ...BACKEND_FULL_BOT.state, turn: { kind: "idle", turn_id: null, started_at: null, task: null },
    queued_deliveries: { count: 0, oldest_at: null }, pending_approvals: 0, session: { id: "s", prompt_stale: null },
    steerable: false, location: { runtime: "house", house: "h2", house_live: false } },
};
export const BACKEND_COMPACT_IDLE_BOT = {
  slug: "fixture-idle", tags: ["coder"], capabilities: ["implement"],
  model: "fixture-model@fixture-path", provider: "vendor-a", turn: { kind: "idle" },
  last_turn: { ended_at: "2026-11-14T04:30:00+00:00", task: "TASK-1234" },
  location: "house (h2 down)", steerable: false,
};

/** FULL_BOT gated by an ops hold, session unreadable, steering unknown, quota exhausted. */
export const BACKEND_FULL_GATED_BOT = {
  ...BACKEND_FULL_BOT, slug: "fixture-gated", quota: "exhausted",
  state: { ...BACKEND_FULL_BOT.state, gated: true, unavailable: ["session"], steerable: null,
    gate: { id: 7, mode: "hold", owner_kind: "ops", reason: "restart", expires_at: null } },
};
export const BACKEND_COMPACT_GATED_BOT = {
  slug: "fixture-gated", tags: ["coder"], capabilities: ["implement"],
  model: "fixture-model@fixture-path", provider: "vendor-a", quota: "exhausted",
  turn: { kind: "executing", task: "TASK-1234", started_at: "2026-11-14T04:40:00+00:00" },
  last_turn: { ended_at: "2026-11-14T04:30:00+00:00", task: "TASK-1234" },
  queued: 2, gated: true, gate: { mode: "hold", owner_kind: "ops", reason: "restart" },
  pending_approvals: 1, location: "h1", prompt_stale: true, steerable: null, unavailable: ["session"],
};

/** FULL_BOT whose gate could not be read (`gated: null`), compact. */
export const BACKEND_COMPACT_UNREAD_GATE_BOT = {
  slug: "fixture-unread", tags: ["coder"], capabilities: ["implement"],
  model: "fixture-model@fixture-path", provider: "vendor-a",
  turn: { kind: "executing", task: "TASK-1234", started_at: "2026-11-14T04:40:00+00:00" },
  last_turn: { ended_at: "2026-11-14T04:30:00+00:00", task: "TASK-1234" },
  queued: 2, gated: null, pending_approvals: 1, location: "h1", prompt_stale: true,
};

/** `_compact_row(BOARD_ROW)` (task_tools.py): nulls dropped, waitingReason capped at 120 chars. */
export const BACKEND_COMPACT_BOARD_ROW = {
  shortId: "TASK-1234", title: "A long representative task title for sizing the board row",
  status: "WAITING", priority: "HIGH", agentBotId: "fixture-coder", updatedAt: "2026-11-14T04:40:00.000Z",
  waitingOn: "RESTART", waitingReason: `${"x".repeat(119)}…`, waitingSince: "2026-11-14T04:00:00.000Z",
};

/** `_without_empty({version: 3, items: [WM_ITEM]})` (working_memory_tools.py). */
export const BACKEND_COMPACT_MEMORY = {
  version: 3, items: [{
    id: "3ae317b6-3c00-48f8-bc65-487b4f6d8311", revision: 2, status: "active", kind: "personal",
    objective: "A representative objective of moderate length for sizing",
    created_at: "2026-11-14T04:00:00+00:00", updated_at: "2026-11-14T04:10:00+00:00",
  }],
};

/** Synthetic current schemas, usable in node and read-only browser acceptance. */
export const COMPACT_BOARD = {
  view: "kanban", updated: "7d", rows: "active", lanes: [
    { id: "todo", label: "To do", active: true, shown: 0, older: 0, rows: [] },
    { id: "backlog", label: "Backlog", active: false, windowed: true, rowsOmitted: true, shown: 109, older: 231, rows: [] },
    { id: "doing", label: "Doing", active: true, shown: 7, older: 0, rows: [
      { shortId: "TASK-42", title: "Tenant: ship agent tools by default", status: "WAITING", agentBotId: "fixture-bot",
        waitingOn: "EXTERNAL", waitingReason: "Waiting for the tenant to finish connecting." },
      { shortId: "TASK-43", title: "Readable tool cards with accurate lane counts and working-memory entries", status: "IN_PROGRESS", agentBotId: "fixture-bot" },
    ] },
    { id: "done", label: "Done", active: false, rowsOmitted: true, windowed: true, shown: 12, older: 500, rows: [] },
  ],
};

export const COMPACT_MEMORY = {
  version: 778, items: [
    { id: "fixture-memory-1", kind: "initiative_link", initiative_task_id: "cuid-fixture", canonical_task_id: "cuid-fixture",
      task_short_id: "TASK-43", task_title: "Readable tool cards", task_status: "IN_PROGRESS",
      objective: "Make Medium tool cards useful at a glance", status: "active",
      next_action: "Verify the compact layout at phone and desktop widths.", blockers: [], checkpoint: "Synthetic fixture only.",
      priority: 1, refs: [], revision: 2, created_at: "2026-11-07T12:00:00Z", updated_at: "2026-11-07T13:00:00Z",
      archived_at: null, removed_at: null },
    { id: "fixture-memory-2", kind: "personal", initiative_task_id: null, canonical_task_id: null, task_short_id: null,
      task_title: null, task_status: null, objective: "Finish the follow-up after the dependency clears", status: "blocked",
      next_action: "Resume after the external callback.", blockers: ["External approval is still pending."], checkpoint: null,
      priority: null, refs: [], revision: 1, created_at: "2026-11-07T12:00:00Z", updated_at: "2026-11-07T13:00:00Z",
      archived_at: null, removed_at: null },
  ],
};
