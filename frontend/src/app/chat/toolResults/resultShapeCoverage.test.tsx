/**
 * TASK-3342: a readable renderer must read every result shape its tool can
 * return, not only the default one. Arguments such as `path`, `cursor` or
 * `action` choose a different shape, and a parser that only knows the default
 * silently drops those calls to the generic JSON view.
 *
 * `observedShapeArgs.json` lists the shape-selecting arguments bots actually
 * passed. Each one, on a tool with a renderer, needs either fixtures here that
 * render readably (one per shape it can select) or an exact reason the shape
 * does not change. A tool with fixtures also needs its default (no selector)
 * shape, since that is often the one left out.
 *
 * Refresh the snapshot from `pgq llm-bawt`: over tool_call_records for the
 * preceding 30 days, excluding protected bots and unattributed records, list
 * each bare tool name with the top-level argument keys among `selectors` that
 * appear at least once, dropping keys the tool does not accept. Names only.
 */

import React from "react";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { TOOL_RESULT_BODIES, toolResultRendererId } from "./registry";
import { toolResultSummary } from "./summaries";
import { call, markup } from "./testRender";

const snapshot: { windowEndUtc: string; selectors: string[]; tools: Record<string, string[]> } = JSON.parse(
  readFileSync(new URL("./observedShapeArgs.json", import.meta.url), "utf8"),
);

interface Variant {
  label: string;
  args: Record<string, unknown>;
  result: unknown;
  /** Proof the readable view shows this shape's content. */
  marker: RegExp;
}

interface ToolShapes {
  variants?: Variant[];
  /** Selector argument → why the result keeps the shape the renderer reads. */
  sameShape?: Record<string, string>;
}

// Synthetic fixtures in the tools' shapes; no real records.
const TASK = { id: "task-cuid-11", shortId: "TASK-11", title: "Alpha widget", status: "IN_PROGRESS", priority: "HIGH", agentBotId: "bot-a" };
const STEPS = [
  { id: "step-1", title: "Plan the widget", status: "COMPLETED", type: "PLAN", output: "Planned in two parts.", orderIndex: 0 },
  { id: "step-2", title: "Build the widget", status: "RUNNING", type: "EDIT_FILE", output: null, orderIndex: 1 },
];
const REVIEW = { id: "review-1", stage: "CODE", verdict: "APPROVE", actorId: "bot-b", body: "Reads correctly.", findings: [],
  createdAt: "2026-10-20T10:00:00Z", round: 1 };

/** One detail page as task_reads.py builds it. */
type PageOpts = { encoding?: string; offset?: number; total?: number; next?: number | null };
function page(path: string, text: string, { encoding = "json", offset = 0, total = offset + text.length, next = null }: PageOpts = {}) {
  return { view: "detail", path, encoding, offset, total_chars: total, version: "v-1", text, next_offset: next,
    ...(next !== null ? { next: { tool: "tasks_get_context", arguments: { task_id: "TASK-11", path, offset: next, version: "v-1" } } } : {}) };
}

const SUMMARY = {
  view: "summary",
  task: {
    ...TASK,
    description: { head: "Make the widget", tail: "readable everywhere.", total_chars: 1200, complete: false, path: "/task/description" },
    steps: { total: 4, shown: 2, path: "/task/steps", status_counts: { COMPLETED: 2, RUNNING: 1, PENDING: 1 },
      items: [{ index: 2, title: "Build the widget", status: "RUNNING" }, { index: 3, title: "Check the widget", status: "PENDING" }] },
    imageUrls: { total: 1, path: "/task/imageUrls" },
    checkLinks: { total: 0, path: "/task/checkLinks", preview: "[]" },
    reviews: { total: 2, shown: 0, path: "/reviews", next_cursor: null, items: [] },
  },
  detail: { tool: "tasks_get_context", arguments: { task_id: "TASK-11", path: "/task", max_chars: 8000 } },
  paging: { offset_unit: "characters", max_chars: 8000, paths: ["/task", "/task/steps/0/output", "/reviews"] },
};

const taskReads: Variant[] = [
  { label: "summary (default)", args: { task_id: "TASK-11" }, result: SUMMARY, marker: /Alpha widget[\s\S]*Steps · 2 of 4 shown[\s\S]*Check the widget/ },
  { label: "whole task page", args: { task_id: "TASK-11", path: "/task" },
    result: page("/task", JSON.stringify({ ...TASK, description: "Make it readable.", steps: STEPS, checkLinks: [], imageUrls: [] })),
    marker: /Alpha widget[\s\S]*Plan the widget/ },
  { label: "steps", args: { task_id: "TASK-11", path: "/task/steps", max_chars: 2600, offset: 0 },
    result: page("/task/steps", JSON.stringify(STEPS)), marker: /\/task\/steps[\s\S]*Plan the widget[\s\S]*Planned in two parts[\s\S]*Build the widget/ },
  { label: "one step", args: { task_id: "TASK-11", path: "/task/steps/1" },
    result: page("/task/steps/1", JSON.stringify(STEPS[1])), marker: /data-task-step="1"[\s\S]*Build the widget/ },
  { label: "step output text", args: { task_id: "TASK-11", path: "/task/steps/0/output" },
    result: page("/task/steps/0/output", "Planned in two parts.", { encoding: "text" }), marker: /Planned in two parts\./ },
  { label: "images", args: { task_id: "TASK-11", path: "/task/imageUrls" },
    result: page("/task/imageUrls", JSON.stringify(["/api/chat/uploads/ma_EXAMPLE1"])), marker: /\/api\/chat\/uploads\/ma_EXAMPLE1\/thumb/ },
  { label: "reviews", args: { task_id: "TASK-11", path: "/reviews" },
    result: page("/reviews", JSON.stringify({ reviews: [REVIEW], total: 3, nextCursor: "cursor-2" })), marker: /Approved[\s\S]*Reads correctly/ },
  { label: "reviews page by cursor", args: { task_id: "TASK-11", path: "/reviews", cursor: "cursor-2" },
    result: page("/reviews", JSON.stringify({ reviews: [REVIEW], total: 3, nextCursor: null })), marker: /Approved/ },
  { label: "other value as fields", args: { task_id: "TASK-11", path: "/task/checkLinks" },
    result: page("/task/checkLinks", JSON.stringify([{ label: "Board", path: "/tasks", steps: ["Open it"] }])), marker: /data-task-page[\s\S]*Open it/ },
  { label: "first page of a long value", args: { task_id: "TASK-11", path: "/task/description", max_chars: 2000 },
    result: page("/task/description", "Part one of the description.", { encoding: "text", total: 5000, next: 28 }),
    marker: /chars 1–28 of 5,000[\s\S]*Part one of the description/ },
  { label: "first page of a long list", args: { task_id: "TASK-11", path: "/reviews", max_chars: 3000 },
    result: page("/reviews", JSON.stringify({ nextCursor: null, reviews: [REVIEW, { ...REVIEW, id: "review-2" }] }).slice(0, -40), { total: 900, next: 300 }),
    marker: /chars 1–[\s\S]*Reads correctly\.[\s\S]*More of this value on the next page/ },
  { label: "continuation page by offset and version", args: { task_id: "TASK-11", path: "/task/steps", offset: 2000, version: "v-1" },
    result: page("/task/steps", '"title":"Check the widget"}]', { offset: 2000 }), marker: /chars 2,001–[\s\S]*Check the widget/ },
];

const SHAPES: Record<string, ToolShapes> = {
  tasks_get_context: { variants: taskReads },
  tasks_get: { variants: taskReads },
  messages_get_by_id: {
    variants: [
      { label: "bare message (default)", args: { message_id: "m7", bot_id: "bot-c" },
        result: { id: "m7", role: "user", content: "the message", timestamp: 1790000000, session_id: "s3" }, marker: /the message/ },
      { label: "with neighbours", args: { message_id: "m7", bot_id: "bot-c", before: 1, after: 1 },
        result: { message: { id: "m7", role: "user", content: "the message", timestamp: 1790000000 },
          before: [{ id: "m6", role: "assistant", content: "before it", timestamp: 1789999990 }], after: [] },
        marker: /before it[\s\S]*the message/ },
    ],
  },
  messages_find: {
    variants: [
      { label: "hits (default)", args: { q: "widget" },
        result: { status: "ok", rung: "words", total: 1, facets: { bot: { "bot-a": 1 } },
          best: [{ id: "m1", bot: "bot-a", session: "s1", ts: "2026-10-20T10:00Z", speaker: "user", snippet: "the widget plan" }], latest: [] },
        marker: /the widget plan/ },
      { label: "handle page past the end", args: { handle: "h-1" }, result: { status: "no_match", reason: "exhausted" },
        marker: /No messages found[\s\S]*No more pages/ },
    ],
  },
  profile: {
    variants: [
      { label: "summary (default)", args: { entity_type: "user", entity_id: "someone" }, result: { result: "User's name: Sam" }, marker: /User's name: Sam/ },
      { label: "attribute list", args: { action: "list", entity_type: "user", entity_id: "someone" },
        result: { result: "[preference] tone: concise (confidence=0.9)\n[fact] city: Example Town (confidence=0.8)" },
        marker: /\[preference\] tone: concise/ },
      { label: "set", args: { action: "set", entity_type: "user", entity_id: "someone", key: "tone", value: "concise" },
        result: { result: "Set [preference] tone = concise" }, marker: /Saved preference <span[^>]*>tone<\/span>/ },
    ],
  },
  messages_context: { sameShape: {
    before: "Counts only: the reply is still {anchor, neighbors}.",
    after: "Counts only: the reply is still {anchor, neighbors}.",
    cursor: "A cursor page keeps {anchor, neighbors, more_*}; the anchor carries ids only.",
    handle: "A handle re-reads the same {anchor, neighbors} thread.",
    offset: "Paging within the anchor keeps {anchor, neighbors}.",
  } },
  messages_get: { sameShape: { summaries_only: "Still a list of message rows." } },
  activity_get: { sameShape: { cursor: "Every page is {activities, total, next_cursor}." } },
  bots_deliveries_list: { sameShape: { include_chat: "Adds fields to each row of {deliveries, total}." } },
  bots_list_available: { sameShape: { detail: "Adds fields to each bot row; the list shape is unchanged." } },
  tasks_board: { sameShape: {
    rows: "Rows filter which lanes carry rows; every reply is {lanes}.",
    view: "kanban and status are both {view, lanes}; only lane ids differ.",
  } },
  tasks_list: { sameShape: { detail: "Adds fields to each task row of {tasks}." } },
  tasks_reviews_list: { sameShape: { cursor: "Every page is {reviews, total, nextCursor}." } },
  tool_calls: { sameShape: {
    before: "A time bound on the same {turns} listing.",
    include_result: "Adds result text to each call; the {turns} listing is unchanged.",
  } },
  working_memory_list: { sameShape: { include_archived: "Archived items are rows of the same {items} list." } },
  schedule_wakeup: { sameShape: { action: "Each action (create, list, cancel) has its own parsed shape, covered in controlResults.test.tsx." } },
  self_house: { sameShape: { action: "list and move_in/move_out are each parsed, covered in controlReviewFixes.test.tsx." } },
  self_model: { sameShape: { action: "view and switch share {bot_id, action, current/previous}, covered in agentAlertResults.test.tsx." } },
  self_system_prompt: { sameShape: { action: "view and edit share {bot_id, action, ...}; the body reads both." } },
  initiative_state: { sameShape: { action: "Every action returns {state} or {error}, covered in agentAlertResults.test.tsx." } },
  browser_tabs: { sameShape: { action: "Playwright replies are markdown sections for every action; the browser body reads them as text." } },
  web_search: { sameShape: { action: "The Codex search action returns the same result rows." } },
};

const FALLBACK = <div data-generic-fallback="1">generic body</div>;

test("every observed shape-selecting argument on a rendered tool has fixtures or a reason", () => {
  const problems: string[] = [];
  for (const [tool, args] of Object.entries(snapshot.tools)) {
    if (!toolResultRendererId(`mcp__bawthub__${tool}`)) continue;
    const shapes = SHAPES[tool];
    for (const arg of args) {
      assert.ok(snapshot.selectors.includes(arg), `${tool}.${arg} is not a listed selector`);
      const covered = shapes?.variants?.some(variant => arg in variant.args);
      const reason = shapes?.sameShape?.[arg]?.trim();
      if (!covered && !reason) problems.push(`${tool}: add a fixture for each result shape "${arg}" can select, or say why the shape is unchanged`);
    }
  }
  for (const [tool, shapes] of Object.entries(SHAPES)) {
    if (!shapes.variants) continue;
    const hasDefault = shapes.variants.some(variant => !Object.keys(variant.args).some(arg => snapshot.selectors.includes(arg)));
    if (!hasDefault) problems.push(`${tool}: add the default (no selector) shape`);
  }
  assert.equal(problems.length, 0, `Result shapes (30 days through ${snapshot.windowEndUtc}):\n${problems.join("\n")}`);
});

for (const [tool, shapes] of Object.entries(SHAPES)) {
  for (const variant of shapes.variants ?? []) {
    test(`${tool} · ${variant.label} renders readably, not as the JSON view`, () => {
      const c = call(tool, variant.result, variant.args);
      const id = toolResultRendererId(c.name);
      assert.ok(id, `${tool} has a renderer`);
      const Body = TOOL_RESULT_BODIES[id];
      for (const expanded of [false, true]) {
        const html = markup(<Body call={c} expanded={expanded} fallback={FALLBACK} />);
        assert.doesNotMatch(html, /data-generic-fallback/, `${tool} · ${variant.label} fell back (expanded=${expanded})`);
        assert.match(html, variant.marker);
      }
      assert.ok(toolResultSummary(c), `${tool} · ${variant.label} has a header summary`);
    });
  }
}
