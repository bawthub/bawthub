import React from "react";
import assert from "node:assert/strict";
import test from "node:test";
import { useAppStore } from "../../useAppStore";
import { ClaudeToolBodyFullscreen } from "../ClaudeToolCallCard";
import { ToolCardHeaderSummary } from "../ToolCardHeaderInfo";
import { TOOL_RESULT_PAGE_CHARS } from "../activity/toolResultApi";
import type { ToolActivityCall } from "../activity/agentActivity";
import { TOOL_RESULT_BODIES, toolResultRendererId } from "./registry";
import { toolResultSummary } from "./summaries";
import { call, markup } from "./testRender";
import { toolResultFullKey } from "./useCompleteToolResult";
import { emptyReviews, refusedStep, resolvedFinding, topTaskReceiptFixtures, updatedSteps } from "./taskReceiptFixtures";

function body(tool: ToolActivityCall, expanded = false) {
  const id = toolResultRendererId(tool.name);
  assert.ok(id);
  const Renderer = TOOL_RESULT_BODIES[id];
  return markup(<Renderer call={tool} expanded={expanded} fallback={<p>Generic fallback</p>} />);
}

const expected = [
  ["TASK-42 · Updated task · In progress · 2 fields", "Search filters stay selected."],
  ["TASK-42 · Linked this turn", "Primary task for this turn"],
  ["TASK-42 · Approved · 0 findings", "The filter keeps its selection when navigating back."],
  ["Archived note · done", "Verify remembered filters"],
  ["TASK-42 · 1 of 2 reviews · Latest: Approved", "1 of 2 reviews returned."],
] as const;

for (const [i, fixture] of topTaskReceiptFixtures.entries()) {
  test(`${fixture.name} renders its scrubbed stored result and keeps Raw`, () => {
    const c = call(fixture.name, fixture.result, fixture.args);
    assert.equal(toolResultSummary(c), expected[i][0]);
    for (const expanded of [false, true]) {
      const rendered = body(c, expanded);
      assert.ok(rendered.includes(expected[i][1]), rendered);
      assert.match(rendered, />Raw</);
      assert.doesNotMatch(rendered, /Generic fallback|data-tool-raw="1"/);
    }
    assert.ok(markup(<ClaudeToolBodyFullscreen call={c} />).includes(expected[i][1]));
  });
}

test("clipped review previews use the complete stored result in the readable body", () => {
  const user = useAppStore.getInitialState().selectedUser;
  const recordId = 312;
  const key = toolResultFullKey(recordId, "bot-x", user);
  for (const i of [2, 4] as const) {
    const { name, args, result } = topTaskReceiptFixtures[i];
    const preview = result.slice(0, 70);
    const c = { ...call(name, preview, args), resultMeta: {
      recordId, previewChars: preview.length, totalChars: result.length, complete: false, available: true,
    } };
    const html = markup(<ClaudeToolBodyFullscreen call={c} />, [[key, result]]);
    assert.match(html, />Approved</);
    assert.match(html, /Open TASK-42/);
    assert.match(html, />Raw</);
    assert.ok(html.includes(expected[i][1]));
  }
});

test("clipped stored review headers summarize the complete result, not submitted arguments", () => {
  const key = toolResultFullKey(312, "bot-x", useAppStore.getInitialState().selectedUser);
  for (const i of [2, 4] as const) {
    const { name, args, result } = topTaskReceiptFixtures[i];
    const preview = result.slice(0, 70);
    const c = { ...call(name, preview, args), resultMeta: {
      recordId: 312, previewChars: preview.length, totalChars: result.length, complete: false, available: true,
    } };
    for (const tool of [c, { ...c, name }]) {
      const cached = markup(<ToolCardHeaderSummary call={tool} preferResult />, [[key, result]]);
      assert.ok(cached.includes(expected[i][0]), cached);
      // TASK-3605: the summary shares the header row from 32rem up, and takes its
      // own line below that instead of truncating to a few letters.
      assert.match(cached, /order-last[^"]*basis-full[^"]*@\[32rem\]\/tool-card:order-none[^"]*@\[32rem\]\/tool-card:basis-auto/);
      assert.doesNotMatch(cached, /task_id=|limit=|idempotency_key=/);
      const missing = markup(<ToolCardHeaderSummary call={tool} />);
      assert.match(missing, /Open to view review result/);
      assert.doesNotMatch(missing, /Approved|task_id=|limit=|idempotency_key=/);
    }
    const large = { ...c, resultMeta: { ...c.resultMeta, totalChars: TOOL_RESULT_PAGE_CHARS + 1 } };
    assert.doesNotMatch(markup(<ToolCardHeaderSummary call={large} />, [[key, result]]), /Approved/);
  }
});

test("saved values and explicit before/after are shown as data, not a JSON tree", () => {
  const c = call("tasks_update", { ok: true, task: { shortId: "TASK-42", title: "Improve search filters", status: "REVIEW", outcome: "Saved filters persist." },
    updated: [{ field: "status", old: "IN_PROGRESS", new: "REVIEW" }, "outcome"] });
  const rendered = body(c, true);
  assert.match(rendered, /IN_PROGRESS<\/span> → REVIEW/);
  assert.match(rendered, /Saved filters persist\./);
  assert.doesNotMatch(rendered, /Submitted outcome/);
});

test("empty lists, a complete step receipt, and a resolved finding read plainly", () => {
  assert.match(body(call("tasks_reviews_list", emptyReviews)), /No reviews returned\./);
  assert.match(body(call("steps_update", updatedSteps)), /Check applied filters/);
  assert.match(body(call("steps_set", { ...updatedSteps, steps: [] })), /Cleared checklist/);
  const finding = body(call("tasks_reviews_resolve_finding", resolvedFinding, { task_id: "TASK-42" }), true);
  for (const text of ["Open TASK-42", "Blocker", "Fixed", "Reload with a filter selected.", "Restored the selection from the URL."]) {
    assert.ok(finding.includes(text), finding);
  }
});

test("errors, malformed JSON and previews marked incomplete use generic fallback", () => {
  const c = call("steps_update", updatedSteps);
  for (const failure of [
    { ...c, error: true }, { ...c, result: refusedStep }, { ...c, result: "[unclosed" },
    { ...c, resultMeta: { recordId: 34, previewChars: 40, totalChars: 160, complete: false, available: true } },
  ]) {
    assert.equal(toolResultSummary(failure), null);
    assert.match(body(failure), /Generic fallback/);
  }
});

test("a truncated create receipt keeps the Open Task link and the generic Raw view", () => {
  const result = '[{"type":"text","text":"{\\"id\\":\\"task-sample\\",\\"shortId\\":\\"TASK-42\\",\\"title\\":\\"Improve search filters\\",\\"status\\":\\"QUEUED\\",\\"description\\":\\"Begins here';
  const c = { ...call("tasks_create", result), resultMeta: { previewChars: result.length, totalChars: 3500, complete: false, available: false } };
  assert.equal(toolResultSummary(c), null);
  const html = markup(<ClaudeToolBodyFullscreen call={c} />);
  assert.match(html, /aria-label="Open TASK-42"/);
  assert.match(html, />Queued</);
  assert.match(html, />Raw</);
  assert.doesNotMatch(markup(<ClaudeToolBodyFullscreen call={{ ...c, error: true }} />), /aria-label="Open TASK-42"/);
});

test("a long create receipt cut in the preview reads its complete stored result, not the raw tree (TASK-3398)", () => {
  const user = useAppStore.getInitialState().selectedUser;
  const created = { id: "task-sample", shortId: "TASK-42", title: "Improve search filters", status: "IN_PROGRESS",
    priority: "HIGH", agentBotId: "bot-x", description: "Reported by the operator. ".repeat(120), steps: [],
    handoff: { state: "delivered", botId: "bot-x", deliveryId: "delivery-1" } };
  const result = JSON.stringify([{ type: "text", text: JSON.stringify(created) }]);
  const preview = result.slice(0, 2000);
  const recordId = 313;
  const c = { ...call("tasks_create", preview), resultMeta: {
    recordId, previewChars: preview.length, totalChars: result.length, complete: false, available: true,
  } };
  const Body = TOOL_RESULT_BODIES[toolResultRendererId("tasks_create")!];
  const html = markup(<Body call={c} expanded={false} fallback={<p>Generic fallback</p>} />,
    [[toolResultFullKey(recordId, "bot-x", user), result]]);
  assert.match(html, /Improve search filters/);
  assert.match(html, />Raw</);
  assert.doesNotMatch(html, /Generic fallback|data-tool-raw="1"/);
});

test("an unparsed task detail keeps the link and generic payload", () => {
  const c = call("tasks_get", { view: "detail", path: "/task/response", task: { id: "task-sample", shortId: "TASK-42", title: "Improve search filters", status: "REVIEW" } });
  assert.equal(toolResultSummary(c), null);
  assert.match(body(c, true), /aria-label="Open TASK-42"[\s\S]*Generic fallback/);
});


test("project instructions and saved project cards show the actual data", () => {
  assert.equal(toolResultSummary(call("projects_list", [])), "0 projects");
  assert.match(body(call("projects_update", { id: "project-sample", name: "Catalog", contextPrompt: "Keep labels consistent." })), /Keep labels consistent\./);
  assert.match(body(call("projects_get_context", { result: "# Catalog\n\n## Context\n\nKeep labels consistent." })), /Keep labels consistent\./);
});
