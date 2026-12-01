import assert from "node:assert/strict";
import test from "node:test";
import { cronAgentBots, dispatchableBots } from "./dispatchEligibility";

test("dispatch skips inactive, unreadable and unlisted bots", () => {
  const canDispatch = dispatchableBots([
    { slug: "byte", tags: [] },
    { slug: "rook", tags: ["coder"] },
    { slug: "dormant", tags: ["coder", "inactive"] },
    { slug: "blind", tags: null },
  ]);
  assert.equal(canDispatch("byte"), true);
  assert.equal(canDispatch("rook"), true);
  assert.equal(canDispatch("dormant"), false);
  assert.equal(canDispatch("blind"), false);
  assert.equal(canDispatch("ghost"), false);
});

test("an empty roster (llm-bawt unreachable) dispatches to nobody", () => {
  assert.equal(dispatchableBots([])("byte"), false);
});

test("cron rejects chat, unknown, inactive and unreadable fallback assignments", () => {
  assert.deepEqual(cronAgentBots([
    { slug: "agent", tags: [], agent_backend: "claude-code" },
    { slug: "chat", tags: [], agent_backend: "default" },
    { slug: "unknown", tags: [] },
    { slug: "blank", tags: [], agent_backend: " " },
    { slug: "inactive", tags: ["inactive"], agent_backend: "claude-code" },
    { slug: "blind", tags: null, agent_backend: "claude-code" },
  ]).map((bot) => bot.slug), ["agent"]);
  assert.deepEqual(cronAgentBots([]), [], "a roster outage cannot turn task assignments into backend evidence");
});
