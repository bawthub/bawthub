import React from "react";
import assert from "node:assert/strict";
import test from "node:test";
import { GenericClaudeBody } from "../toolBodies/GenericToolBodies";
import { ToolRequest, ToolResponse } from "./ToolRequestResponse";
import { requestSummary, requestText } from "./requestSummary";
import { call, markup } from "./testRender";

for (const args of [null, undefined, {}, { request: {} }]) {
  test(`missing/empty request ${JSON.stringify(args)} is explicit`, () => {
    assert.equal(requestSummary(args), "No arguments");
    assert.match(markup(<ToolRequest args={args} />), /Request[\s\S]*No arguments/);
  });
}

test("identifying fields lead even when a long description comes first", () => {
  const args = { request: { description: "background ".repeat(200), task_id: "TASK-42", q: "needle", limit: 0 } };
  assert.equal(requestSummary(args), "task_id: TASK-42 · q: needle · limit: 0");
  const html = markup(<ToolRequest args={args} />);
  assert.match(html, /TASK-42/);
  assert.doesNotMatch(html, /background|data-tool-request-full/);
});

test("compact request never serializes nested trees", () => {
  const payload = { toJSON() { throw new Error("must remain lazy"); } };
  assert.doesNotThrow(() => markup(<ToolRequest args={{ task_id: "TASK-42", payload }} />));
  assert.equal(requestSummary({ values: Array(10000).fill("x") }), "values: [10000 items]");
});

test("full readable arguments retain long tails and existing redaction markers", () => {
  const args = { task_id: "TASK-42", payload: { text: `${"x".repeat(8000)}TAILMARKER`, token: "[REDACTED]" }, enabled: false };
  const compact = markup(<ToolRequest args={args} />);
  assert.ok(compact.length < 4000);
  assert.doesNotMatch(compact, /TAILMARKER/);
  // Complete serialization remains available to the local disclosure, not to density.
  const full = requestText(args);
  assert.match(full, /TAILMARKER/);
  assert.match(full, /\[REDACTED\]/);
  assert.match(full, /"enabled": false/);
  assert.deepEqual(JSON.parse(requestText(args)), args);
});

test("scalar, array and false/zero arguments are preserved", () => {
  assert.equal(requestSummary(false), "false");
  assert.equal(requestSummary(0), "0");
  assert.equal(requestText([0, false, "[REDACTED]"]), '[\n  0,\n  false,\n  "[REDACTED]"\n]');
});

for (const [overrides, expected] of [
  [{ status: "pending" }, /Response[\s\S]*Running[\s\S]*No response yet/],
  [{ status: "pending", execTracked: true }, /Response[\s\S]*Queued[\s\S]*No response yet/],
  [{ status: "interrupted" }, /Response[\s\S]*Interrupted[\s\S]*outcome unknown/],
  [{ status: "completed" }, /Response[\s\S]*No response recorded/],
  [{ status: "completed", error: true }, /Response[\s\S]*Failed[\s\S]*No response recorded/],
] as const) {
  test(`response state ${JSON.stringify(overrides)} stays explicit`, () => {
    const c = { ...call("example", null), ...overrides };
    const html = markup(<ToolResponse call={c} />);
    assert.match(html, expected);
    assert.doesNotMatch(html, /text-emerald|>completed</);
  });
}

for (const expanded of [false, true]) {
  test(`generic ${expanded ? "Full" : "Med"} has response, then request, then Raw`, () => {
    const c = call("unrendered", { answer: "RESPONSEMARKER" }, { request: { task_id: "TASK-42", q: "needle" } });
    const html = markup(<GenericClaudeBody call={c} expanded={expanded} />);
    assert.match(html, /task_id: TASK-42/);
    assert.match(html, /RESPONSEMARKER/);
    // TASK-2057: DOM (and so focus/read) order puts the raw Request after the
    // response at every width; there is no Request/Response split.
    assert.ok(html.indexOf('data-tool-response="1"') < html.indexOf('data-tool-request="1"'));
    assert.ok(html.indexOf('data-tool-request="1"') < html.indexOf(">Raw<"));
    assert.doesNotMatch(html, /data-tool-raw="1"/);
    assert.doesNotMatch(html, /data-split-pane=|style="order:/);
  });
}

test("generic empty/failed calls keep request and honest response without inferred success", () => {
  const noArgs = markup(<GenericClaudeBody call={call("unrendered", null, null)} />);
  assert.match(noArgs, /No arguments/);
  assert.match(noArgs, /No response recorded/);
  const failed = markup(<GenericClaudeBody call={{ ...call("unrendered", "FAILEDRESPONSE", { q: "request" }), error: true }} />);
  assert.match(failed, /Response[\s\S]*Failed[\s\S]*FAILEDRESPONSE[\s\S]*Request[\s\S]*request/);
  assert.doesNotMatch(failed, /text-emerald|>completed</);
});
