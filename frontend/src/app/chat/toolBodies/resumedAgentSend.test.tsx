import React from "react";
import assert from "node:assert/strict";
import test from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ToolActivityCall } from "../activity/agentActivity";
import ClaudeToolCallCard from "../ClaudeToolCallCard";
import { ChildToolCallsContext, AgentReportOwnsResponseContext } from "../toolMeta";
import { buildTurnModel } from "../turnModel";

// TASK-1963: a SendMessage that resumes a stopped sub-agent nests that
// worker's tool calls (parented to the SendMessage tool_use) like Agent does.
const send: ToolActivityCall = {
  key: "send", name: "SendMessage", toolUseId: "call_send", turnId: "t", messageId: "m", index: 1, iteration: 1,
  createdAt: "2026-11-02T22:14:06Z", status: "pending", result: null,
  arguments: { to: "aa9c95d57b4f0c6d5", message: "Continue the fix" },
};
const child = (key: string, name: string, args: Record<string, unknown>): ToolActivityCall => ({
  key, name, toolUseId: `tu_${key}`, parentToolUseId: "call_send", turnId: "t", messageId: "m", index: 2, iteration: 1,
  createdAt: "2026-11-02T22:14:23Z", status: "pending", result: null, arguments: args,
});
const kids = [child("e1", "Edit", { file_path: "/repo/RESUMEDFILE.ts", old_string: "a", new_string: "b" }),
  child("b1", "Bash", { command: "echo RESUMEDCMD" })];

const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false, enabled: false, gcTime: Infinity } } });
test.after(() => queryClient.clear());

function render(call: ToolActivityCall, children: ToolActivityCall[], reportOwns = true) {
  return renderToStaticMarkup(
    <QueryClientProvider client={queryClient}>
    <ChildToolCallsContext.Provider value={new Map(children.length ? [["call_send", children]] : [])}>
      <AgentReportOwnsResponseContext.Provider value={reportOwns}>
        <ClaudeToolCallCard call={call} defaultExpanded={false} groupViewLevel="preview" />
      </AgentReportOwnsResponseContext.Provider>
    </ChildToolCallsContext.Provider>
    </QueryClientProvider>);
}

test("turn model pulls tool calls parented to a SendMessage under that card", () => {
  const model = buildTurnModel({ content: "", calls: [send, ...kids], streaming: true });
  assert.deepEqual(model.childrenByParent.get("call_send")?.map((c) => c.key), ["e1", "b1"]);
});

test("resumed SendMessage renders its worker's tool calls live inside the card", () => {
  const html = render(send, kids);
  assert.match(html, /RESUMEDFILE/);
  assert.match(html, /RESUMEDCMD/);
  assert.doesNotMatch(html, /Spawning sub-agent/);
});

test("completed resumed SendMessage keeps its own returned report in full chat", () => {
  const html = render({ ...send, status: "completed", result: "WORKERREPORT" }, kids);
  assert.match(html, /RESUMEDCMD/);
  assert.match(html, /WORKERREPORT/);
});

test("plain SendMessage with nothing run under it keeps the ordinary body", () => {
  const html = render(send, []);
  assert.doesNotMatch(html, /Spawning sub-agent/);
  assert.doesNotMatch(html, /RESUMEDCMD/);
});
