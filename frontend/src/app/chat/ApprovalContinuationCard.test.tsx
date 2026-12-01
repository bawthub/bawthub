import assert from "node:assert/strict";
import test from "node:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";

import { ApprovalContinuationCard } from "./ApprovalContinuationCard";

const continuation = {
  kind: "executed" as const,
  toolName: "ops_run",
  approvalRequestId: "mcp-appr-1",
  result: { job_id: "j1", operation: "svc.restart-app", state: "succeeded", args: {} },
};

test("collapsed card is a 44px disclosure button with no dangling aria-controls (TASK-1631)", () => {
  const html = renderToStaticMarkup(
    <ApprovalContinuationCard continuation={continuation} timestamp={null} animate={false} />,
  );
  assert.match(html, /<button[^>]*aria-expanded="false"/);
  assert.match(html, /min-h-11/);
  assert.doesNotMatch(html, /aria-controls=/, "no aria-controls while the panel is unmounted");
  assert.match(html, /Restart app/);
  assert.doesNotMatch(html, /svc\.restart-app|>ops_run</);
});
