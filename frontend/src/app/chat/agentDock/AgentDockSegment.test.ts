import React from "react";
import assert from "node:assert/strict";
import test from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import AgentDockSegment, { agentCountLabel, agentSegmentVisible } from "./AgentDockSegment";
import { deriveDockState } from "./useAgentDock";
import type { ToolActivityCall } from "../activity/agentActivity";

const call: ToolActivityCall = {
  key: "agent-1", toolUseId: "agent-1", turnId: "turn-1", messageId: "prompt-1",
  createdAt: "2026-10-13T10:00:00Z", index: 0, iteration: 0,
  name: "Agent", arguments: { description: "Check logs" }, result: null, status: "pending",
};

test("a running agent shows on the dock line with what is running, not a bare count", () => {
  const dock = deriveDockState({ "prompt-1": [call] }, {}, () => "prompt-1");
  assert.equal(agentSegmentVisible(dock), true);
  const html = renderToStaticMarkup(React.createElement(AgentDockSegment, {
    dock, expanded: false, onExpandedChange: () => {}, panelHost: { current: null },
  }));
  assert.match(html, /1 agent/);
  assert.match(html, /Check logs/);
  assert.match(html, /aria-expanded="false"/);
  assert.doesNotMatch(html, /Running agents/);
});

test("the open list overlays above the line", () => {
  const dock = deriveDockState({ "prompt-1": [call] }, {}, () => "prompt-1");
  const html = renderToStaticMarkup(React.createElement(AgentDockSegment, {
    dock, expanded: true, onExpandedChange: () => {}, panelHost: { current: null },
  }));
  assert.match(html, /aria-label="Running agents"/);
  assert.match(html, /bottom-full/);
});

test("finished batch leaves the line; counts read queued and done", () => {
  const done = deriveDockState({ "prompt-1": [{ ...call, status: "completed", durationMs: 1000 }] }, {}, () => "prompt-1");
  assert.equal(agentSegmentVisible(done), false);
  assert.equal(agentCountLabel({ ...done, activeCount: 0, queuedCount: 2 }), "2 queued · 1 done");
  assert.equal(agentCountLabel({ ...done, activeCount: 2, queuedCount: 0 }), "2 agents · 1 done");
});
