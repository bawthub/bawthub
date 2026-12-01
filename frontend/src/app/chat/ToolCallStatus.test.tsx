import React from "react";
import assert from "node:assert/strict";
import test from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import ToolCallStatus from "./ToolCallStatus";
import type { ToolActivityCall } from "./activity/agentActivity";

const call: ToolActivityCall = {
  key: "call-1", turnId: "turn-1", messageId: "user-1", name: "Bash",
  createdAt: "2026-09-27T10:00:00Z", index: 1, iteration: 1,
  arguments: {}, result: null, status: "pending",
};

test("pending status uses the yellow pulse without a redundant Running label", () => {
  const html = renderToStaticMarkup(<ToolCallStatus call={call} />);
  assert.doesNotMatch(html, />Running/);
  assert.match(html, /motion-safe:animate-ping/);
  assert.doesNotMatch(html, /Tool completed|class="[^"]*\bhidden\b|NaN/);
});

test("known success and failure have accessible terminal labels", () => {
  for (const error of [true, false]) {
    const html = renderToStaticMarkup(<ToolCallStatus call={{ ...call, status: "completed", result: "", error }} />);
    assert.match(html, new RegExp(`aria-label="Tool ${error ? "failed" : "completed"}"`));
    assert.doesNotMatch(html, /Running|animate-ping/);
  }
});

test("interrupted tools have a neutral visible label and no success or running indicator", () => {
  const html = renderToStaticMarkup(<ToolCallStatus call={{ ...call, status: "interrupted" }} />);
  assert.match(html, /Tool interrupted; outcome unknown/);
  assert.match(html, />Interrupted</);
  assert.doesNotMatch(html, /Tool completed|animate-|text-emerald|bg-emerald/);
});

test("user-escalated tools are labelled as interrupted, not failed or denied", () => {
  const html = renderToStaticMarkup(<ToolCallStatus call={{
    ...call, status: "completed", error: true,
    result: "Interrupted by mid-turn steering — this tool call was cancelled before it completed (not a permission denial).",
  }} />);
  assert.match(html, /aria-label="Interrupted by user"/);
  assert.match(html, />Interrupted</);
  assert.doesNotMatch(html, /Tool failed|Tool completed|outcome unknown/);
});

test("terminal call without result does not pretend it succeeded", () => {
  const html = renderToStaticMarkup(<ToolCallStatus call={{ ...call, status: "completed" }} />);
  assert.match(html, /no tool result recorded/);
  assert.doesNotMatch(html, /Tool completed|Running|text-emerald/);
});
