import React from "react";
import assert from "node:assert/strict";
import test from "node:test";
import ClaudeToolCallCard from "../ClaudeToolCallCard";
import type { ToolActivityCall } from "../activity/agentActivity";
import { staticMarkup } from "./testRender";
import { toolCardCopyText } from "./toolCardCopy";

const base: ToolActivityCall = {
  key: "copy-1", name: "mcp__example__lookup_record", turnId: "t", messageId: "m",
  createdAt: "2026-10-18T17:00:00Z", index: 1, iteration: 1,
  status: "completed", durationMs: 2345, result: "line one\nline two",
  arguments: { record_id: "abc-123", note: "multi\nline" },
};
const opts = { locale: "en-US", timeZone: "America/New_York" };

test("copy text carries tool, server, time with zone, duration, status, full request and response", () => {
  const text = toolCardCopyText(base, opts);
  assert.equal(text, [
    "Tool: lookup_record (mcp__example__lookup_record)",
    "Server: example MCP",
    "Time: Oct 18, 2026, 1:00:00 PM EDT",
    "Duration: 2.35 s",
    "Status: completed",
    "",
    "Request:",
    JSON.stringify(base.arguments, null, 2),
    "",
    "Response:",
    "line one\nline two",
  ].join("\n"));
});

test("a fetched complete response replaces the cut preview; short and running calls read plainly", () => {
  assert.match(toolCardCopyText(base, { ...opts, response: "FULL BODY" }), /Response:\nFULL BODY$/);
  const native = toolCardCopyText({ ...base, name: "Bash", durationMs: 12, arguments: { command: "ls" }, result: { ok: true } }, opts);
  assert.match(native, /^Tool: Bash\nTime:/);
  assert.match(native, /Duration: 12 ms/);
  assert.match(native, /Response:\n\{\n {2}"ok": true\n\}$/);
  const running = toolCardCopyText({ ...base, status: "pending", result: null, durationMs: undefined }, opts);
  assert.match(running, /Duration: still running\nStatus: running/);
  assert.match(running, /Response:\n\(no response yet\)$/);
});

test("every card density has exactly one copy, in the header", () => {
  for (const level of ["minimal", "preview", "expanded"] as const) {
    const html = staticMarkup(<ClaudeToolCallCard call={base} defaultExpanded groupViewLevel={level} />);
    assert.equal((html.match(/aria-label="Copy/g) ?? []).length, 1, level);
    const head = html.slice(html.indexOf("tool-card-head"), html.indexOf("tool-card-head") + 6000);
    assert.match(head, /data-testid="tool-card-copy"/, level);
  }
});
