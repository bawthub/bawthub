import React from "react";
import assert from "node:assert/strict";
import test from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { AgentDockView, runningLabel, tokenText } from "./FloatingAgentPill";
import { deriveDockState } from "./useAgentDock";
import type { ToolActivityCall } from "../activity/agentActivity";

const call: ToolActivityCall = {
  key: "agent-1", toolUseId: "agent-1", turnId: "turn-1", messageId: "prompt-1",
  createdAt: "2026-10-13T10:00:00Z", index: 0, iteration: 0,
  name: "Agent", arguments: { description: "Check logs" }, result: null, status: "pending",
};

test("running agent opens as a compact pill with direct details and optional stats", () => {
  const dock = deriveDockState({ "prompt-1": [call] }, {}, () => "prompt-1");
  const html = renderToStaticMarkup(React.createElement(AgentDockView, { dock }));
  assert.match(html, /aria-label="Open agent activity details"/);
  assert.match(html, /aria-label="Show agent stats"/);
  assert.match(html, /1 agent running/);
  assert.doesNotMatch(html, /tokens used|spawning…|aria-label="Agent stats"/);
});

test("header counts workers and queued resumes; tokens distinguish unknown, partial, measured", () => {
  assert.equal(runningLabel({ activeCount: 6, queuedCount: 0 }), "6 agents running");
  assert.equal(runningLabel({ activeCount: 1, queuedCount: 1 }), "1 agent running · 1 queued");
  assert.equal(runningLabel({ activeCount: 0, queuedCount: 2 }), "2 queued");
  assert.equal(tokenText(null, false), "—");
  assert.equal(tokenText(1500, true).startsWith("≥"), true);
  assert.equal(tokenText(0, false), "0");
});
