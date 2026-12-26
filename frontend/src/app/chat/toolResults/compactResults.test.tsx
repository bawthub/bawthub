import React from "react";
import assert from "node:assert/strict";
import test from "node:test";
import { TOOL_RESULT_BODIES, toolResultRendererId } from "./registry";
import { toolResultSummary } from "./summaries";
import { call, markup } from "./testRender";
import { parseTaskBoard } from "./taskResults";
import { parseWorkingMemory } from "./workingMemoryResults";
import {
  BACKEND_COMPACT_BOT,
  BACKEND_COMPACT_GATED_BOT,
  BACKEND_COMPACT_IDLE_BOT,
  BACKEND_COMPACT_MEMORY,
  BACKEND_COMPACT_UNREAD_GATE_BOT,
  BACKEND_FULL_BOT,
  BACKEND_FULL_GATED_BOT,
  BACKEND_FULL_IDLE_BOT,
  COMPACT_BOARD,
  COMPACT_MEMORY,
} from "./compactResultFixtures";
import { parseBotsAvailable } from "./botsResults";
import type { ToolActivityCall } from "../activity/agentActivity";
import { useAppStore } from "@/lib/useAppStore";
import { toolCallFailed } from "../activity/agentActivity";
import ClaudeToolCallCard from "../ClaudeToolCallCard";

function render(c: ToolActivityCall, expanded = false, seed: Parameters<typeof markup>[1] = []) {
  const id = toolResultRendererId(c.name);
  assert.ok(id);
  const Body = TOOL_RESULT_BODIES[id];
  return markup(<Body call={c} expanded={expanded} fallback={<p>Generic fallback</p>} />, seed);
}

test("screenshot-like board distinguishes total, window, returned, omitted, limited and older counts", () => {
  const view = parseTaskBoard(COMPACT_BOARD)!;
  assert.deepEqual(view.lanes[1], {
    id: "backlog", label: "Backlog", active: false, windowed: true, rowsOmitted: true,
    shown: 109, older: 231, rows: [], unrecognized: 0,
  });
  const html = render(call("tasks_board", COMPACT_BOARD));
  assert.match(html, /Backlog <strong[^>]*>340</);
  assert.match(html, /Backlog:<\/span> 0 returned \/ 109 in window · 231 older · rows omitted/);
  assert.match(html, /Doing:<\/span> 2 returned \/ 7 in lane · limited/);
  assert.match(html, /Done:<\/span> 0 returned \/ 12 in window · 500 older · rows omitted/);
  assert.ok(html.indexOf('data-task-row="TASK-42"') < html.indexOf('data-board-coverage'));
  assert.match(html, /On External/);
  assert.match(html, /Waiting for the tenant/);
  assert.doesNotMatch(html, /No tasks|board is empty/);
  assert.equal(toolResultSummary(call("tasks_board", COMPACT_BOARD)), "2 returned · 859 tasks in all");
});

test("board handles all-omitted, empty, unknown rows, wrapped history and full detail", () => {
  const board = { lanes: [COMPACT_BOARD.lanes[1]] };
  assert.match(render(call("tasks_board", board)), /No task rows returned/);
  assert.doesNotMatch(render(call("tasks_board", board)), /No tasks|board is empty/);
  assert.match(render(call("tasks_board", { lanes: [] })), /board is empty/);
  assert.match(render(call("tasks_board", { lanes: [{ id: "unknown", rows: [{}], shown: 1 }] })), /1 unrecognized in Raw/);
  const wrapped = { content: [{ type: "text", text: JSON.stringify(COMPACT_BOARD) }] };
  assert.deepEqual(parseTaskBoard(wrapped), parseTaskBoard(COMPACT_BOARD));
  const long = { lanes: [{ id: "doing", rows: [{ shortId: "TASK-1", title: "x".repeat(2000), status: "WAITING" }] }] };
  // TASK-3605: one line per task closed (full title in its tooltip), wrapped when opened.
  assert.match(render(call("tasks_board", long)), /basis-40 truncate" title="x{2000}"/);
  assert.doesNotMatch(render(call("tasks_board", long), true), /basis-40 truncate/);
});

test("working memory exposes human content, linked identity, next actions and blockers before Request and Raw", () => {
  for (const result of [COMPACT_MEMORY, JSON.stringify(COMPACT_MEMORY),
    { result: JSON.stringify([{ type: "text", text: JSON.stringify(COMPACT_MEMORY) }]) }]) {
    const c = call("working_memory_list", result);
    assert.equal(toolResultRendererId(c.name), "working_memory_list");
    const html = render(c);
    assert.match(html, /Make Medium tool cards useful at a glance/);
    assert.match(html, /data-task-tag=""[^>]*>TASK-43/);
    assert.match(html, /Next: <\/span>Verify the compact layout/);
    assert.match(html, /Blocked: <\/span>External approval/);
    assert.doesNotMatch(html, /fixture-memory-1|revision|778|Generic fallback/);
    assert.ok(html.indexOf('data-working-memory-entry') < html.indexOf('data-tool-request'));
    assert.ok(html.indexOf('data-tool-request') < html.indexOf(">Raw<"));
    assert.equal(toolResultSummary(c), "2 entries · 1 active · 1 blocked");
  }
});

test("memory handles empty, sparse, unknown, legacy, malformed, pending and long results without invented fields", () => {
  assert.match(render(call("working_memory_list", { version: 1, items: [] })), /No working-memory entries returned/);
  const sparse = render(call("working_memory_list", { items: [{ future: true }, null, "legacy",
    { title: "Legacy title", initiative_task_id: "TASK-9", status: "future-status" },
    { objective: "x".repeat(3000), next_action: "y".repeat(3000), blockers: ["z".repeat(3000)] }] }));
  assert.match(sparse, /Untitled entry/);
  assert.match(sparse, /Legacy title/);
  assert.match(sparse, /TASK-9/);
  assert.match(sparse, /Future status/);
  assert.match(sparse, /2 unrecognized entries available in Raw/);
  assert.match(sparse, /line-clamp-2/);
  assert.equal(parseWorkingMemory({ error: "unauthorized" }), null);
  assert.equal(parseWorkingMemory({ error: "unavailable", items: [] }), null);
  assert.equal(parseWorkingMemory({ version: 1 }), null);
  assert.equal(parseWorkingMemory('{"items":['), null);
  assert.match(render(call("working_memory_list", COMPACT_MEMORY, {}, "pending")), /Generic fallback/);
  assert.match(render({ ...call("working_memory_list", COMPACT_MEMORY), error: true }), /Generic fallback/);
});

test("both result bodies page large lists instead of mounting unlimited rows", () => {
  const items = Array.from({ length: 125 }, (_, i) => ({ objective: `Entry ${i}`, status: "planned" }));
  assert.equal((render(call("working_memory_list", { items })).match(/data-working-memory-entry/g) ?? []).length, 20);
  assert.match(render(call("working_memory_list", { items })), /1–20 of 125 entries/);
  const rows = Array.from({ length: 125 }, (_, i) => ({ shortId: `TASK-${i + 1}`, title: `Title ${i}` }));
  const html = render(call("tasks_board", { lanes: [{ id: "doing", shown: 125, rows }] }), true);
  assert.equal((html.match(/data-task-row/g) ?? []).length, 20);
  assert.match(html, /1–20 of 125 returned rows/);
});

test("memory uses complete stored result, not a parseable saved preview", () => {
  const full = JSON.stringify(COMPACT_MEMORY);
  const c = { ...call("working_memory_list", { items: [] }), resultMeta:
    { recordId: 2137, complete: false, available: true, previewChars: 12, totalChars: full.length } };
  assert.doesNotMatch(render(c), /No working-memory entries returned/);
  const user = useAppStore.getInitialState().selectedUser;
  assert.match(render(c, false, [[["tool-result-full", 2137, "bot-x", user], full]]), /Make Medium tool cards useful at a glance/);
});

const WM_ITEM = { id: "wm-1", objective: "Ship readable memory cards", status: "planned", task_short_id: "TASK-2390",
  next_action: "Write the body", blockers: ["Waiting on review"], checkpoint: "Parser reused", revision: 3 };

test("working memory create and update read as plain cards with one-line headers", () => {
  const created = call("working_memory_create", { item: WM_ITEM, version: 7, replayed: false },
    { objective: "Ship readable memory cards", idempotency_key: "0f6c-uuid" });
  const html = render(created);
  assert.match(html, /data-working-memory-write="created"/);
  assert.match(html, /Saved a new note/);
  assert.match(html, /Ship readable memory cards/);
  assert.match(html, /data-task-tag=""[^>]*>TASK-2390/);
  assert.match(html, /Next: <\/span>Write the body/);
  assert.match(html, /Blocked: <\/span>Waiting on review/);
  assert.match(html, /Checkpoint: Parser reused/);
  assert.equal(toolResultSummary(created), "New note · planned · TASK-2390");
  assert.equal(toolCallFailed(created), false);

  const updated = call("working_memory_update", { item: { ...WM_ITEM, status: "active" }, version: 8, changed: true },
    { item_id: "wm-1", expected_revision: 3, checkpoint: "x", next_action: "y", clear: ["blockers"] });
  assert.equal(toolResultSummary(updated), "Updated next action, blockers, checkpoint · active · TASK-2390");
  assert.match(render(updated), /Changed: next action, blockers, checkpoint/);
  const archived = call("working_memory_update", { item: { ...WM_ITEM, status: "done" }, changed: true }, { status: "done" });
  assert.match(render(archived), /Archived note/);
  assert.equal(toolResultSummary(call("working_memory_create", { item: WM_ITEM, replayed: true })), "Already saved · planned · TASK-2390");
});

test("working memory refusals show as failed, not green", () => {
  const capped = call("working_memory_create", JSON.stringify({ error: "cap_exceeded", message: "objective exceeds 160 characters", cap: "objective" }));
  assert.equal(toolCallFailed(capped), true);
  assert.match(render(capped), /Not saved<\/p>.*objective exceeds 160 characters/);
  assert.equal(toolResultSummary(capped), "Not saved: objective exceeds 160 characters");
  const stale = call("working_memory_update", { error: "revision_conflict", message: "the item changed; re-read it and retry", item: WM_ITEM });
  assert.equal(toolCallFailed(stale), true);
  assert.match(render(stale), /Not saved: note changed since last read/);
  assert.match(render(stale), /Nothing was written/);
  assert.equal(toolResultSummary(stale), "Not saved: note changed since last read");
  // TASK-3605: any MCP result that is only an error report reads as failed.
  assert.equal(toolCallFailed(call("working_memory_list", { error: "x" })), true);
  assert.equal(toolCallFailed(call("working_memory_list", { error: "x", items: [] })), false);
  assert.match(render(call("working_memory_create", '{"item":')), /Generic fallback/);
});

test("a cut working-memory write takes its status, header and body from the complete stored result", () => {
  const user = useAppStore.getInitialState().selectedUser;
  const long = { ...WM_ITEM, checkpoint: "c".repeat(1900), next_action: "n".repeat(400) };
  const cases = [
    { result: { error: "revision_conflict", message: "the item changed; re-read it and retry", item: long }, failed: "true", text: /Not saved: note changed since last read/ },
    { result: { item: long, version: 9, changed: true }, failed: "false", text: /Updated note/ },
  ];
  cases.forEach(({ result, failed, text }, i) => {
    const full = JSON.stringify(result);
    assert.ok(full.length > 2000);
    const recordId = 93000 + i;
    const c = { ...call("working_memory_update", full.slice(0, 2000), { item_id: "wm-1", expected_revision: 3, checkpoint: "x" }),
      resultMeta: { recordId, complete: false, available: true, previewChars: 2000, totalChars: full.length } };
    const html = markup(<ClaudeToolCallCard call={c} defaultExpanded />, [[["tool-result-full", recordId, "bot-x", user], full]]);
    assert.match(html, new RegExp(`data-tool-failed="${failed}"`));
    assert.match(html, failed === "true" ? /aria-label="Tool failed"/ : /aria-label="Tool completed"/);
    assert.match(html, text);
  });
});

// TASK-2595: the backend's own compact and full bot rows, captured in compactResultFixtures.
const LIVE_FIELDS = ["turn", "turnStartedAt", "turnTask", "lastEndedAt", "lastTask", "queued", "pendingApprovals",
  "gated", "gate", "location", "promptStale", "steerable", "unavailable", "model", "provider"] as const;

function botFacts(result: unknown) {
  return parseBotsAvailable(result)!.bots.map(bot => Object.fromEntries(LIVE_FIELDS.map(field => [field, bot[field]])));
}

test("bots_list_available reads the same live facts from the compact default and detail=full rows", () => {
  const unreadFull = { ...BACKEND_FULL_BOT, slug: "fixture-unread", state: { ...BACKEND_FULL_BOT.state, gated: null, gate: null } };
  const compact = [BACKEND_COMPACT_BOT, BACKEND_COMPACT_IDLE_BOT, BACKEND_COMPACT_GATED_BOT, BACKEND_COMPACT_UNREAD_GATE_BOT];
  const full = [BACKEND_FULL_BOT, BACKEND_FULL_IDLE_BOT, BACKEND_FULL_GATED_BOT, unreadFull];
  assert.deepEqual(botFacts(compact), botFacts(full));
  assert.deepEqual(botFacts([BACKEND_COMPACT_BOT])[0], {
    turn: "executing", turnStartedAt: "2026-11-14T04:40:00+00:00", turnTask: "TASK-1234",
    lastEndedAt: "2026-11-14T04:30:00+00:00", lastTask: "TASK-1234", queued: 2, pendingApprovals: 1,
    gated: false, gate: undefined, location: "h1", promptStale: true, steerable: undefined, unavailable: [],
    model: "fixture-model@fixture-path", provider: "vendor-a",
  });
  const [, idle, gated, unread] = botFacts(compact);
  assert.equal(idle.location, "house (h2 down)");
  assert.equal(idle.steerable, false);
  assert.equal(gated.gate, "hold · ops · restart");
  assert.equal(gated.steerable, null);
  assert.deepEqual(gated.unavailable, ["session"]);
  assert.equal(unread.gated, null);
});

test("the compact bots card shows turn and task, last turn, queue, gate, location, model and unreadable state", () => {
  const result = { result: JSON.stringify([{ type: "text", text: JSON.stringify([BACKEND_COMPACT_BOT, BACKEND_COMPACT_IDLE_BOT,
    BACKEND_COMPACT_GATED_BOT, BACKEND_COMPACT_UNREAD_GATE_BOT]) }]) };
  const c = call("bots_list_available", result);
  assert.equal(toolResultSummary(c), "4 bots · 3 working");
  const html = render(c);
  const row = (slug: string) => html.match(new RegExp(`<li[^>]*data-bot-row="${slug}"[\\s\\S]*?</li>`))?.[0] ?? "";

  const coder = row("fixture-coder");
  assert.match(coder, />Executing<\/span>[\s\S]*?aria-label="Open TASK-1234"[\s\S]*?data-task-tag=""[^>]*>TASK-1234</);
  assert.match(coder, /since <time dateTime="2026-11-14T04:40:00\+00:00"/);
  assert.match(coder, /2 queued deliveries/);
  assert.match(coder, /1 pending approval/);
  assert.match(coder, /· h1</);
  assert.match(coder, /· vendor-a</);
  assert.match(coder, /title="fixture-model@fixture-path"[^>]*>· fixture-model</);
  assert.match(coder, /Prompt stale/);
  assert.doesNotMatch(coder, /data-bot-last-turn|Gated|Gate unknown|steer/i);

  const idle = row("fixture-idle");
  assert.match(idle, />Idle</);
  assert.match(idle, /data-bot-last-turn="1"[\s\S]*ended <time dateTime="2026-11-14T04:30:00\+00:00"[\s\S]*>TASK-1234</);
  assert.match(idle, /house \(h2 down\)/);
  assert.match(idle, /Not steerable/);
  assert.doesNotMatch(idle, /queued|pending approval|Prompt stale/);

  const gated = row("fixture-gated");
  assert.match(gated, />Gated</);
  assert.match(gated, /hold · ops · restart/);
  assert.match(gated, /Steering unknown/);
  assert.match(gated, /Unreadable: session/);
  assert.match(gated, /quota exhausted/);

  assert.match(row("fixture-unread"), />Gate unknown</);
  assert.doesNotMatch(html, /Generic fallback/);
});

// Board rows from the backend: backendGolden.test.tsx renders the real ones.
test("compact working-memory items from the backend render without their dropped fields", () => {
  const memory = render(call("working_memory_list", BACKEND_COMPACT_MEMORY));
  assert.match(memory, /A representative objective of moderate length for sizing/);
  assert.doesNotMatch(memory, /Generic fallback|unrecognized|Next:|Blocked:/);
  assert.equal(toolResultSummary(call("working_memory_list", BACKEND_COMPACT_MEMORY)), "1 entry · 1 active");
});

// The chat path's line-per-row and agent path's wrapped list (TASK-3397) are
// covered with the backend's real stored results in backendGolden.test.tsx.

test("one unreadable bots row is counted instead of blanking the card", () => {
  const view = parseBotsAvailable([BACKEND_COMPACT_BOT, { tags: ["no-slug"] }])!;
  assert.equal(view.bots.length, 1);
  assert.equal(view.unreadable, 1);
  assert.match(render(call("bots_list_available", [BACKEND_COMPACT_BOT, { tags: [] }])), /1 unreadable row: see Raw/);
});
