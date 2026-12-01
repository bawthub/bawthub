import React from "react";
import assert from "node:assert/strict";
import test from "node:test";
import ClaudeToolCallCard, { ClaudeToolBodyFullscreen } from "./ClaudeToolCallCard";
import AgentActivityRow from "./AgentActivityRow";
import type { ToolActivityCall } from "./activity/agentActivity";
import { staticMarkup as renderToStaticMarkup, streamMarkup as renderToReadableStream } from "./toolResults/testRender";
import { deriveDockState } from "./agentDock/useAgentDock";

const call: ToolActivityCall = { key: "interrupted", turnId: "t", messageId: "u", name: "Bash",
  createdAt: "2026-09-27T10:00:00Z", index: 1, iteration: 1,
  arguments: { command: "long-running-command", file_path: "src/example.ts", kind: "update" },
  result: null, status: "interrupted" };

for (const name of ["Bash", "Read", "Write", "Edit", "Grep", "file_change", "mcp__example__tool"]) {
  test(`${name} interrupted card has a neutral status and no running/result-success UI`, async () => {
    const stream = await renderToReadableStream(<ClaudeToolCallCard call={{ ...call, name, provider: name === "file_change" ? "codex" : undefined }} defaultExpanded />);
    await stream.allReady;
    const html = await new Response(stream).text();
    assert.match(html, /Tool interrupted; outcome unknown/);
    assert.doesNotMatch(html, /running…|Running|animate-ping|animate-spin|>completed<|Tool completed|Patch applied/);
  });
}

test("generic interrupted tool result no longer renders a running spinner", () => {
  const html = renderToStaticMarkup(<AgentActivityRow messageId="u" calls={[{ ...call, name: "legacy_custom" }]} defaultCollapsed={false} />);
  assert.match(html, /[Ii]nterrupted; outcome unknown/);
  assert.doesNotMatch(html, /running…|animate-ping|animate-spin|>completed<|Tool completed/);
});

test("interrupted parent retires stale subagent liveness without claiming failure or success", () => {
  const dock = deriveDockState({ u: [{ ...call, name: "Agent", toolUseId: "agent-tool" }] },
    { "agent-tool": [{ taskId: "child", description: "child", status: "running", updatedAt: 100 }] }, () => "u");
  assert.equal(dock.activeCount, 0);
  assert.equal(dock.entries[0].failed, false);
  assert.equal(dock.entries[0].call.status, "interrupted");
});

test("interrupted fullscreen body does not resume its pending indicator", () => {
  const html = renderToStaticMarkup(<ClaudeToolBodyFullscreen call={call} />);
  assert.doesNotMatch(html, /running…|Running|animate-ping|animate-spin|>completed</);
});
