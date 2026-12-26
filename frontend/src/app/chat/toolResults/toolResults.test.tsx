import React from "react";
import assert from "node:assert/strict";
import test from "node:test";
import type { ToolActivityCall } from "../activity/agentActivity";
import { ClaudeToolBodyFullscreen } from "../ClaudeToolCallCard";
import { useAppStore } from "@/lib/useAppStore";
import { TOOL_RESULT_BODIES, toolResultRendererId } from "./registry";
import { toolResultSummary } from "./summaries";
import { call, markup, type Seed } from "./testRender";
import { rawText, useParsedToolResult } from "./ToolResultParts";
import { messageByIdSummary, parseMessageById, parseMessagesContext, parseMessagesFind } from "./messageResults";
import { parseDelivery, parseOpsJob } from "./opsResults";
import { parseTaskBoard, parseTaskList, parseTaskRead } from "./taskResults";

// Synthetic fixtures in the shapes the tools return; no real records.
const TASK_A = { shortId: "TASK-11", title: "Alpha widget", status: "IN_PROGRESS", priority: "HIGH", agentBotId: "bot-a" };
const TASK_B = { shortId: "TASK-12", title: "Beta widget", status: "QUEUED", priority: "LOW", agentBotId: null };

const BOARD = { view: "kanban", updated: "7d", q: "widget", lanes: [
  { id: "todo", label: "To do", shown: 1, older: 0, rows: [TASK_B] },
  { id: "doing", label: "Doing", shown: 1, older: 2, rows: [TASK_A] },
  { id: "done", label: "Done", shown: 0, older: 0, rows: [] },
] };
const LIST = { tasks: [TASK_A, TASK_B], total: 40 };
const SEMANTIC = { mode: "semantic", results: [{ ...TASK_A, score: 0.61 }] };
const DETAIL = { ...TASK_A, description: "Make the widget readable.", blockedReason: null, checkLinks: [{ path: "/x" }],
  steps: [{ title: "Plan", status: "COMPLETED" }, { title: "Build", status: "IN_PROGRESS" }], archivedAt: null };
const CONTEXT = "# TASK-11 — Alpha widget\n\n**Status:** IN_PROGRESS\n**Priority:** HIGH\n**Assigned to:** bot-a\n\n## Description\nMake it readable.";

const FIND = { status: "ok", rung: "words", total: 5, facets: { bot: { "bot-b": 1, "bot-a": 3 } },
  best: [{ id: "m1", bot: "bot-a", session: "s1", ts: "2026-10-20T10:00Z", speaker: "user", hits: 2, snippet: "the widget plan" }],
  latest: [{ id: "m1", bot: "bot-a", session: "s1", ts: "2026-10-20T10:00Z", speaker: "user", snippet: "the widget plan" },
    { id: "m2", bot: "bot-b", session: "s2", ts: "2026-10-21T10:00Z", speaker: "bot", snippet: "widget shipped" }] };
const THREAD = { status: "ok",
  anchor: { bot: "bot-a", id: "m5", session: "s1", speaker: "user", ts: "2026-10-20T10:00:00Z", content: "Anchor text", truncated: false },
  neighbors: { before: [{ id: "m4", speaker: "delivery", ts: "2026-10-20T09:59:00Z", snippet: "Message from bot", truncated: true }],
    after: [{ id: "m6", speaker: "bot", ts: "2026-10-20T10:01:00Z", snippet: "Reply text", truncated: true }] },
  more_before: "cursor", more_after: null };
const BY_ID = { before: [], after: [{ id: "m8", role: "assistant", content: "after", timestamp: 1790000100, session_id: "s3" }],
  message: { id: "m7", role: "user", content: "the message", timestamp: 1790000000, session_id: "s3", author: { entity_type: "user", entity_id: "someone" } } };

const DELIVERY = { delivery_id: "delivery-1", status: "QUEUED", target_bot_id: "bot-b", reply_mode: "async", task_id: "TASK-11",
  idempotency_key: "k1", duplicate: false, success: true };
const OPS = { id: "job1", job_id: "job1", operation: "svc.restart", state: "succeeded", terminal: true, exit_code: 0,
  started_at: "2026-10-20T10:00:00Z", finished_at: "2026-10-20T10:01:05Z", submitted_at: "2026-10-20T09:59:59Z",
  caller: { bot_id: "bot-a" }, args: { reason: "deploy", nested: { x: 1 } }, output_tail: "ok\n", error_text: null };

/** MCP wraps results as `{result: "<json text>"}`, sometimes inside content blocks. */
const wrapped = (value: unknown) => ({ result: JSON.stringify([{ type: "text", text: JSON.stringify(value) }]) });

const FALLBACK = <div data-generic-fallback="1">generic body</div>;

function render(c: ToolActivityCall, expanded = false, seed: Seed = []): string {
  const id = toolResultRendererId(c.name);
  assert.ok(id, `${c.name} has a renderer`);
  const Body = TOOL_RESULT_BODIES[id];
  return markup(<Body call={c} expanded={expanded} fallback={FALLBACK} />, seed);
}

test("every listed tool has a renderer on any MCP server prefix or bare (Codex); others do not", () => {
  const names = ["tasks_board", "tasks_list", "tasks_search_semantic", "tasks_get", "tasks_get_context", "messages_find",
    "messages_context", "messages_get_by_id", "bots_send_message", "ops_run", "ops_job_status"];
  for (const name of names) {
    assert.ok(toolResultRendererId(`mcp__bawthub__${name}`), name);
    assert.ok(toolResultRendererId(`mcp__other__${name}`), `${name} on another server`);
    assert.ok(toolResultRendererId(name), `${name} bare (Codex)`);
  }
  assert.equal(toolResultRendererId("mcp__bawthub__tasks_update"), "tasks_write");
  assert.equal(toolResultRendererId("tasks_update"), "tasks_write");
  assert.equal(toolResultRendererId("TasksBoard"), undefined, "only MCP-style names");
});

test("parsers read wrapped results and reject other shapes", () => {
  assert.equal(parseTaskBoard(wrapped(BOARD))?.lanes.length, 3);
  assert.equal(parseTaskList(wrapped(LIST))?.total, 40);
  assert.equal(parseTaskList(SEMANTIC)?.semantic, true);
  const read = parseTaskRead(DETAIL);
  assert.deepEqual(read?.kind === "task" && read.task.steps.map((step) => step.status), ["COMPLETED", "IN_PROGRESS"]);
  assert.deepEqual(parseTaskRead({ result: CONTEXT }), { kind: "doc", doc: { shortId: "TASK-11", title: "Alpha widget",
    status: "IN_PROGRESS", priority: "HIGH", bot: "bot-a", markdown: CONTEXT } });
  const find = parseMessagesFind(wrapped(FIND));
  assert.deepEqual(find?.bots, [["bot-a", 3], ["bot-b", 1]]);
  assert.equal(find?.latest[1].speaker, "assistant", "the tool's `bot` speaker is the assistant");
  const thread = parseMessagesContext(THREAD);
  assert.equal(thread?.before[0].bot, "bot-a", "neighbors inherit the anchor's bot");
  assert.equal(thread?.moreBefore, true);
  assert.equal(thread?.moreAfter, false);
  const byId = parseMessageById(BY_ID, { bot_id: "bot-c" });
  assert.equal(byId?.anchor.bot, "bot-c");
  assert.equal(byId?.anchor.at, new Date(1790000000 * 1000).toISOString());
  assert.equal(parseDelivery(DELIVERY, { request: { message: "hello there" } })?.message, "hello there");
  assert.equal(parseOpsJob(OPS)?.durationSeconds, 65);
  assert.deepEqual(parseOpsJob(OPS)?.args, [["reason", "deploy"]], "only scalar args are listed");
  for (const parse of [parseTaskBoard, parseTaskList, parseTaskRead, parseMessagesFind, parseMessagesContext, parseOpsJob]) {
    assert.equal(parse({ unrelated: true }), null);
    assert.equal(parse('{"cut off mid'), null);
  }
});

test("collapsed headers get one line each", () => {
  const cases: [ToolActivityCall, string][] = [
    [call("tasks_board", wrapped(BOARD)), "2 returned · 4 tasks in all"],
    [call("tasks_list", LIST), "2 of 40 tasks"],
    [call("tasks_search_semantic", SEMANTIC), "1 match"],
    [call("tasks_get", DETAIL), "TASK-11 · IN_PROGRESS · Alpha widget"],
    [call("tasks_get_context", CONTEXT), "TASK-11 · IN_PROGRESS · Alpha widget"],
    [call("messages_find", FIND), "5 hits · bot-a 3, bot-b 1"],
    [call("messages_context", THREAD), "“Anchor text” · +2 around"],
    [call("messages_get_by_id", BY_ID, { bot_id: "bot-c" }), "“the message” · +1 around"],
    [call("bots_send_message", DELIVERY, { message: "please review" }), "→ bot-b · Queued · TASK-11 · “please review”"],
    [call("ops_job_status", OPS), "svc.restart · Succeeded · 1m 5s"],
  ];
  for (const [c, expected] of cases) assert.equal(toolResultSummary(c), expected, c.name);
  assert.equal(toolResultSummary(call("ops_run", { ...OPS, state: "failed", exit_code: 2 })), "Job failed · svc.restart · exit 2 · 1m 5s");
  assert.equal(toolResultSummary(call("bots_send_message", { ...DELIVERY, success: false, error: "timeout" })), "→ bot-b · not sent · TASK-11");
  assert.equal(toolResultSummary(call("tasks_board", BOARD, {}, "pending")), null, "nothing until the call finishes");
  assert.equal(toolResultSummary({ ...call("tasks_board", BOARD), error: true }), null, "errors keep the default header");
});

for (const [name, result, args, identity] of [
  ["tasks_get_context", CONTEXT, { task_id: "TASK-11" }, "task_id: TASK-11"],
  ["tasks_get", DETAIL, { task_id: "TASK-11" }, "task_id: TASK-11"],
  ["tasks_board", BOARD, { q: "widget", limit: 3 }, "q: widget"],
  ["tasks_search_semantic", SEMANTIC, { query: "widget" }, "query: widget"],
  ["messages_find", FIND, { q: "needle", bot_id: "bot-a" }, "q: needle"],
  ["messages_context", THREAD, { message_id: "m5" }, "message_id: m5"],
  ["messages_get_by_id", BY_ID, { message_id: "m7", bot_id: "bot-c" }, "message_id: m7"],
  ["bots_send_message", DELIVERY, { target_bot_id: "bot-b", message: "please review" }, "target_bot_id: bot-b"],
  ["ops_run", OPS, { operation: "svc.restart" }, "operation: svc.restart"],
  ["ops_job_status", OPS, { job_id: "job1" }, "job_id: job1"],
] as const) {
  test(`${name} shows identifiable Request before readable Response without Raw`, () => {
    const html = render(call(name, result, { request: args }));
    assert.match(html, /data-tool-request="1"/);
    assert.ok(html.includes(identity));
    const contentMarker = name === "bots_send_message" ? 'data-outgoing-message="1"' : 'data-tool-response="1"';
    assert.ok(html.includes(contentMarker));
    // TASK-2057: readable response first, then Request, then Raw.
    assert.ok(html.indexOf(contentMarker) < html.indexOf('data-tool-request="1"'));
    assert.ok(html.indexOf('data-tool-request="1"') < html.indexOf(">Raw<"));
    assert.doesNotMatch(html, /data-tool-raw="1"|data-generic-fallback/);
  });
}

test("task bodies use TaskTag with a separate status badge, then Raw", () => {
  const board = render(call("tasks_board", wrapped(BOARD)));
  assert.match(board, /data-task-tag=""[^>]*>TASK-12</);
  assert.match(board, /To do <strong[^>]*>1</);
  assert.match(board, /2 older/);
  assert.doesNotMatch(board, /data-lane="done"/, "empty lanes are left out");
  assert.match(board, /Filtered by “widget”/);
  assert.ok(board.indexOf("TASK-12") < board.indexOf(">Raw<"), "readable content leads; Raw is last");
  const detail = render(call("tasks_get", DETAIL));
  assert.match(detail, /Steps · 1\/2 done/);
  assert.match(detail, /In progress/i);
  assert.match(detail, /1 check link on the task/);
  const context = render(call("tasks_get_context", CONTEXT));
  assert.match(context, /Make it readable\./);
  assert.doesNotMatch(context, /# TASK-11/, "the heading is shown as TaskTag and title, not repeated");
});

test("message bodies show who, where, when and the text; best matches are not repeated", () => {
  const find = render(call("messages_find", FIND));
  assert.match(find, /Best matches/);
  assert.equal((find.match(/the widget plan/g) ?? []).length, 1);
  assert.match(find, /widget shipped/);
  assert.match(find, /<time dateTime="2026-10-20T10:00Z"/);
  assert.match(find, /5 hits in all; 2 shown/);
  const thread = render(call("messages_context", THREAD));
  assert.ok(thread.indexOf("Message from bot") < thread.indexOf("Anchor text") && thread.indexOf("Anchor text") < thread.indexOf("Reply text"));
  assert.match(thread, /Earlier messages not shown/);
  assert.doesNotMatch(thread, /Later messages not shown/);
});

test("delivery and ops bodies", () => {
  const sent = render(call("bots_send_message", { ...DELIVERY, status: "DELIVERED", reply_mode: "waited", content: "Looks good." },
    { request: { message: "please review", target_bot_id: "bot-b" } }));
  assert.match(sent, /please review/);
  assert.match(sent, /Reply[\s\S]*Looks good\./);
  assert.match(sent, /Delivered/);
  const failed = render(call("ops_run", { ...OPS, state: "failed", exit_code: 3, error_text: "unit failed" }));
  assert.match(failed, /svc\.restart/);
  assert.match(failed, /exit 3/);
  assert.match(failed, /unit failed/);
  assert.match(failed, /Reason<\/dt><dd[^>]*>deploy/);
});

test("unknown shapes, errors and pending calls fall back to the generic body", () => {
  for (const c of [
    call("tasks_board", { error: "nope" }),
    call("messages_find", '{"cut off'),
    { ...call("ops_run", OPS), error: true },
    call("tasks_get", DETAIL, {}, "pending"),
  ]) {
    assert.match(render(c), /data-generic-fallback="1"/, c.name);
  }
});

test("the card routes every registered tool to its renderer, ahead of per-tool special cases", () => {
  // Through the real card dispatch, not the registry map: tasks_get used to be
  // caught by the task-chip body first and never reached its renderer.
  const detail = markup(<ClaudeToolBodyFullscreen call={call("tasks_get", DETAIL)} />);
  assert.match(detail, /Steps · 1\/2 done/);
  assert.match(detail, />Raw</);
  const board = markup(<ClaudeToolBodyFullscreen call={call("tasks_board", BOARD)} />);
  assert.match(board, /To do <strong[^>]*>1</);
  // tasks_update has no renderer and keeps the task-chip body.
  const update = markup(<ClaudeToolBodyFullscreen call={call("tasks_update", DETAIL)} />);
  assert.doesNotMatch(update, /Steps · 1\/2 done/);
  assert.match(update, /data-tool-request="1"/);
  assert.match(update, /data-tool-response="1"/);
  assert.match(update, />Raw</);
});

function RawProbe({ c }: { c: ToolActivityCall }) {
  const { value, raw } = useParsedToolResult(c, parseTaskList);
  return <pre data-total={value?.total ?? "none"}>{value ? rawText(raw) : "no value"}</pre>;
}

test("a cut preview that still parses is never shown; the complete result is, and Raw is exactly it", () => {
  const user = useAppStore.getInitialState().selectedUser;
  const fullKey = (id: number) => ["tool-result-full", id, "bot-x", user] as const;

  // Markdown: the heading survives the cut, so the preview parses.
  const fullContext = `${CONTEXT}\n\n## Notes\nThe tail only the full record has.`;
  const contextMeta = { recordId: 21, previewChars: CONTEXT.length, totalChars: fullContext.length, complete: false, available: true };
  const cutContext = { ...call("tasks_get_context", CONTEXT), resultMeta: contextMeta };
  assert.equal(toolResultSummary(cutContext), null, "the header keeps the argument detail");
  assert.match(render(cutContext), /Loading the complete result|data-generic-fallback/, "the cut preview is not rendered");
  assert.doesNotMatch(render(cutContext), /Make it readable\./);
  const context = render(cutContext, false, [[fullKey(21), fullContext]]);
  assert.match(context, /The tail only the full record has\./);

  // JSON: a cut list that happens to be valid JSON.
  const fullList = JSON.stringify({ tasks: [TASK_A, TASK_B], total: 2 });
  const listMeta = { recordId: 22, previewChars: 20, totalChars: fullList.length, complete: false, available: true };
  const cutList = { ...call("tasks_list", { tasks: [TASK_A], total: 1 }), resultMeta: listMeta };
  assert.equal(toolResultSummary(cutList), null);
  assert.doesNotMatch(render(cutList), /TASK-11/);
  const list = render(cutList, false, [[fullKey(22), fullList]]);
  assert.match(list, /TASK-12/);
  const probe = markup(<RawProbe c={cutList} />, [[fullKey(22), fullList]]);
  assert.match(probe, /data-total="2"/);
  assert.ok(probe.includes(`>${fullList}<`), "Raw is the stored text verbatim, not re-serialized");

  // No record to fetch: the fallback, never the cut preview.
  assert.match(render({ ...cutList, resultMeta: { ...listMeta, recordId: undefined } }), /data-generic-fallback="1"/);

  // A complete stored string is shown verbatim too.
  assert.equal(rawText('{"a":  1}'), '{"a":  1}');
  assert.equal(rawText({ a: 1 }), '{\n  "a": 1\n}');
});

test("a duplicate send reads as already sent, not delivered", () => {
  const duplicate = call("bots_send_message", { ...DELIVERY, status: "DELIVERED", duplicate: true }, { message: "please review" });
  assert.equal(toolResultSummary(duplicate), "→ bot-b · already sent · TASK-11 · “please review”");
  const body = render(duplicate);
  assert.match(body, /Already sent/);
  assert.doesNotMatch(body, />Delivered</);
  assert.match(body, /title="Existing delivery: Delivered"/);
});

test("an out-of-range timestamp is dropped instead of throwing", () => {
  const huge = { ...BY_ID, message: { ...BY_ID.message, timestamp: 1e100 } };
  assert.equal(parseMessageById(huge)?.anchor.at, undefined);
  assert.doesNotThrow(() => messageByIdSummary(call("messages_get_by_id", huge)));
  assert.equal(toolResultSummary(call("messages_get_by_id", huge)), "“the message” · +1 around");
});

test("Codex bare MCP names reach the same renderers and summaries as Claude's mcp__ names (TASK-1984)", () => {
  const codex = (c: ToolActivityCall): ToolActivityCall => ({ ...c, name: c.name.replace(/^mcp__bawthub__/, ""), provider: "codex" });
  // Codex wraps MCP results as {_meta, content:[{text}]}.
  const codexResult = (value: unknown) => ({ _meta: null, content: [{ type: "text", text: JSON.stringify(value) }] });
  const detail = codex(call("tasks_get", codexResult(DETAIL), { task_id: "TASK-11" }));
  assert.equal(detail.name, "tasks_get");
  assert.equal(toolResultRendererId(detail.name), "tasks_get");
  assert.equal(toolResultSummary(detail), "TASK-11 · IN_PROGRESS · Alpha widget");
  assert.match(markup(<ClaudeToolBodyFullscreen call={detail} />), /Steps · 1\/2 done/);
  const sent = codex(call("bots_send_message", codexResult({ ...DELIVERY, status: "DELIVERED", reply_mode: "waited", content: "Looks good." }),
    { message: "please review", target_bot_id: "bot-b" }));
  assert.equal(toolResultRendererId(sent.name), "bots_send_message");
  assert.match(markup(<ClaudeToolBodyFullscreen call={sent} />), /Reply[\s\S]*Looks good\./);
  // A missing provider (history/HTTP stream) routes the same way.
  assert.equal(toolResultRendererId("tasks_board"), "tasks_board");
  // Natives and built-ins are never treated as MCP results.
  for (const name of ["shell", "file_change", "Read", "ToolSearch"]) assert.notEqual(toolResultRendererId(name), "tasks_get", name);
});
