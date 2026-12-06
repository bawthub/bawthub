import assert from "node:assert/strict";
import test from "node:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { ToolCardHeaderSummary } from "./ToolCardHeaderInfo";
import type { ToolActivityCall } from "./activity/agentActivity";

// TASK-2614: a bare tool name has no namespace descriptor, so the header must
// not render the same argument summary as both descriptor and detail.
test("a bare tool's header shows its arguments once", () => {
  const call = {
    key: "tool-search-header", name: "tool_search", status: "pending",
    createdAt: "2026-11-24T12:00:00Z",
    arguments: { query: "select:companion_memory_search", max_results: 3 },
  } as unknown as ToolActivityCall;
  const html = renderToStaticMarkup(<ToolCardHeaderSummary call={call} />);
  const text = html.replace(/<[^>]+>/g, "\u0000");
  const visible = text.split("\u0000").filter((chunk) => chunk.includes("select:companion_memory_search"));
  assert.equal(visible.length, 1, html);
});
