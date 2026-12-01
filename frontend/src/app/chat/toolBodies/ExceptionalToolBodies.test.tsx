import React from "react";
import assert from "node:assert/strict";
import test from "node:test";
import type { ToolActivityCall } from "../activity/agentActivity";
import { staticMarkup } from "../toolResults/testRender";
import { AgentSubagentBody } from "./AgentSubagentBody";
import { PendingApprovalToolBody, ResolvedApprovalBody } from "./ApprovalToolBody";
import { requestSummary } from "../toolResults/requestSummary";
import { ChildToolCallsContext } from "../toolMeta";

const base: ToolActivityCall = {
  key: "exception", name: "Agent", turnId: "t", messageId: "m", index: 1, iteration: 1,
  createdAt: "2026-10-31T00:00:00Z", status: "completed", result: "SUPPLIEDRESPONSE",
  arguments: { prompt: "Inspect requested files", description: "Delegate inspection" },
};
function pair(html: string) {
  assert.match(html, /data-tool-request="1"/);
  assert.match(html, /data-tool-response="1"/);
  // TASK-2057: response first, then the raw Request row, then Raw.
  assert.ok(html.indexOf('data-tool-response="1"') < html.indexOf('data-tool-request="1"'));
  assert.ok(html.indexOf('data-tool-request="1"') < html.indexOf(">Raw<"));
  assert.doesNotMatch(html, /data-tool-raw="1"/);
}
for (const name of ["Agent", "Workflow"]) {
  test(`${name} keeps request, response preview and existing hand-back`, () => {
    const html = staticMarkup(<AgentSubagentBody call={{ ...base, name }} defaultDetailOpen />);
    pair(html);
    assert.match(html, /prompt: Inspect requested files/);
    assert.match(html, /SUPPLIEDRESPONSE/);
    assert.match(html, /Returned to agent/);
    // TASK-2057: Request/Raw close the body, after the closing hand-back card.
    assert.ok(html.lastIndexOf("Returned to agent") < html.indexOf('data-tool-request="1"'));
  });
  for (const status of ["pending", "interrupted"] as const) {
    test(`${name} ${status} has honest empty response`, () => {
      const html = staticMarkup(<AgentSubagentBody call={{ ...base, name, status, result: null }} defaultDetailOpen />);
      pair(html);
      assert.match(html, status === "pending" ? /No response yet/ : /Interrupted; outcome unknown/);
      assert.doesNotMatch(html, /Returned to agent/);
    });
  }
}
test("agent Request/Raw follow nested child tool cards and the hand-back (TASK-2057)", () => {
  const child: ToolActivityCall = { ...base, key: "child", name: "Read", index: 2, toolUseId: "child-use",
    arguments: { file_path: "/tmp/CHILDMARKER.txt" }, result: "child output" };
  const html = staticMarkup(
    <ChildToolCallsContext.Provider value={new Map([["agent-use", [child]]])}>
      <AgentSubagentBody call={{ ...base, toolUseId: "agent-use" }} defaultDetailOpen />
    </ChildToolCallsContext.Provider>,
  );
  assert.match(html, /CHILDMARKER/);
  // The child card has its own Request row; the Agent's own is the last one.
  const agentRequest = html.lastIndexOf('data-tool-request="1"');
  assert.ok(html.lastIndexOf("CHILDMARKER") < agentRequest);
  assert.ok(html.lastIndexOf("Returned to agent") < agentRequest);
  assert.ok(agentRequest < html.lastIndexOf(">Raw<"));
});
test("agent full/modal keeps complete args lazy and exposes returned report", () => {
  const html = staticMarkup(<AgentSubagentBody call={{ ...base, arguments: { prompt: "x".repeat(1500) + "FULLTAIL" } }} expanded resultFirst />);
  pair(html);
  assert.doesNotMatch(html, /FULLTAIL|data-tool-request-full="1"/);
  assert.match(html, /SUPPLIEDRESPONSE/);
  assert.equal((html.match(/Returned to agent/g) ?? []).length, 1);
});
for (const approvalStatus of ["approved", "denied", "cancelled", "responded", "superseded"] as const) {
  test(`resolved ${approvalStatus} approval retains request, actual response and decision`, () => {
    const html = staticMarkup(<ResolvedApprovalBody call={{ ...base, name: "Bash", approvalStatus, arguments: { command: "inspect-files" } }} />);
    pair(html);
    assert.match(html, /command: inspect-files/);
    assert.match(html, /SUPPLIEDRESPONSE/);
    assert.match(html, /Approval gate/);
  });
}
test("superseded approval is non-actionable, names its successor and never says Approved", () => {
  const html = staticMarkup(<ResolvedApprovalBody call={{
    ...base, name: "ops_run", approvalStatus: "superseded",
    result: { status: "superseded", message: "Superseded by fixture-successor; no action submitted." },
  }} />);
  assert.match(html, /Superseded/);
  assert.match(html, /fixture-successor/);
  assert.doesNotMatch(html, />Approved<|<button[^>]*>Approve/);
});
test("pending approval keeps empty response separate from actionable picker", () => {
  const html = staticMarkup(<PendingApprovalToolBody call={{ ...base, status: "pending", result: null }} botId="fixture" requestId="fixture" />);
  pair(html);
  assert.match(html, /No response yet/);
});
test("question request summary identifies the actual question without serializing its options", () => {
  assert.equal(requestSummary({ questions: [{ question: "Which environment?", options: [1, 2, 3] }] }), "question: Which environment?");
});

test("long sub-agent runs render only the most recent child tool cards (TASK-2008)", async () => {
  const { ChildToolCallsContext } = await import("../toolMeta");
  const { SUBAGENT_CHILD_WINDOW } = await import("./AgentSubagentBody");
  const total = SUBAGENT_CHILD_WINDOW + 105;
  const children: ToolActivityCall[] = Array.from({ length: total }, (_, i) => ({
    ...base, key: `child-${i}`, name: "Bash", toolUseId: `child-${i}`, index: i + 2,
    arguments: { command: `echo CHILDMARK${String(i).padStart(4, "0")}` }, result: "ok",
  }));
  const parent = { ...base, toolUseId: "parent" };
  const html = staticMarkup(
    <ChildToolCallsContext.Provider value={new Map([["parent", children]])}>
      <AgentSubagentBody call={parent} defaultDetailOpen />
    </ChildToolCallsContext.Provider>,
  );
  assert.match(html, /Show 105 earlier tools/);
  assert.doesNotMatch(html, /CHILDMARK0000/);
  assert.doesNotMatch(html, /CHILDMARK0104/);
  assert.match(html, new RegExp(`CHILDMARK${String(total - 1).padStart(4, "0")}`));
  assert.match(html, /CHILDMARK0105/);
});

test("inline agent defaults to the compact summary; detail stays closed (TASK-2367)", () => {
  const child: ToolActivityCall = { ...base, key: "child", name: "Read", index: 2, toolUseId: "child-use",
    parentToolUseId: "agent-use", arguments: { file_path: "/tmp/CHILDMARKER.txt" }, result: "child output" };
  const html = staticMarkup(
    <ChildToolCallsContext.Provider value={new Map([["agent-use", [child]]])}>
      <AgentSubagentBody call={{ ...base, toolUseId: "agent-use" }} />
    </ChildToolCallsContext.Provider>,
  );
  assert.match(html, /data-agent-summary-card/);
  assert.match(html, /1 tool/);
  assert.doesNotMatch(html, /data-tool-request="1"/);
  assert.doesNotMatch(html, />Raw</);
  assert.doesNotMatch(html, /Returned to agent/);
});
