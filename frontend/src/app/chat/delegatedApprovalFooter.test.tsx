import React from "react";
import assert from "node:assert/strict";
import test, { after } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import ClaudeToolCallCard from "./ClaudeToolCallCard";
import type { ToolActivityCall } from "./activity/agentActivity";

// TASK-1973: a delegated decision lands after the card has already rendered and
// clamped its completed body. The gold panel must sit outside the clipped body
// frame so it is fully visible at every density.
const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
after(() => queryClient.clear());
const render = (el: React.ReactElement) =>
  renderToStaticMarkup(<QueryClientProvider client={queryClient}>{el}</QueryClientProvider>);

const call: ToolActivityCall = {
  key: "gate", turnId: "t", messageId: "m", name: "mcp__bawthub__ops_run", index: 1, iteration: 1,
  createdAt: "2026-11-03T01:00:00Z", status: "completed", result: "queued",
  arguments: { operation: "bawthub.restart-frontend" }, approvalStatus: "approved",
};
const delegated = { ...call, approvalResolvedByBot: "gavel", approvalResolutionMessage: "Window is clear." };

function bodyFrame(html: string): string {
  const start = html.indexOf('class="tool-card-body');
  assert.ok(start >= 0, "body frame rendered");
  const footer = html.indexOf("data-delegated-approval-footer");
  return footer > start ? html.slice(start, footer) : html.slice(start);
}

for (const density of ["preview", "expanded", "minimal"] as const) {
  test(`delegated decision renders outside the clipped body at ${density} density`, () => {
    const html = render(<ClaudeToolCallCard call={delegated} defaultExpanded={false} groupViewLevel={density} />);
    assert.equal(html.match(/data-delegated-decision/g)?.length, 1);
    assert.match(html, /data-delegated-approval-footer/);
    assert.match(html, /Window is clear\./);
    if (density !== "minimal") {
      assert.doesNotMatch(bodyFrame(html), /data-delegated-decision/);
      assert.ok(html.indexOf("tool-card-body") < html.indexOf("data-delegated-approval-footer"));
    }
  });
}

test("the gold panel appears when the decision fills in on a live update", () => {
  const pending = render(<ClaudeToolCallCard call={call} defaultExpanded={false} groupViewLevel="preview" />);
  const decided = render(<ClaudeToolCallCard call={delegated} defaultExpanded={false} groupViewLevel="preview" />);
  assert.doesNotMatch(pending, /data-delegated/);
  assert.match(pending, /max-h-\[160px\]/);
  assert.match(decided, /data-delegated-approval-footer/);
  assert.doesNotMatch(bodyFrame(decided), /data-delegated-decision/);
});

test("approvals Operator decided himself keep only the in-body gate row", () => {
  const html = render(<ClaudeToolCallCard call={call} defaultExpanded={false} groupViewLevel="expanded" />);
  assert.match(html, /Approval gate/);
  assert.doesNotMatch(html, /data-delegated/);
});
