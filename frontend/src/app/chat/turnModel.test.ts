import assert from "node:assert/strict";
import test from "node:test";
import type { ToolActivityCall } from "./activity/agentActivity";
import { buildTurnModel, needsTrailingShell, type TurnRenderItem } from "./turnModel";

function call(overrides: Partial<ToolActivityCall> = {}): ToolActivityCall {
  return {
    key: "tool-1",
    turnId: "turn-1",
    messageId: "message-1",
    createdAt: "2026-08-06T12:00:00Z",
    index: 0,
    iteration: 1,
    name: "Bash",
    arguments: {},
    result: null,
    status: "completed",
    textOffset: 5,
    ...overrides,
  };
}

test("buildTurnModel preserves text-tool-text ordering", () => {
  const model = buildTurnModel({
    content: "first\n\nsecond",
    calls: [call()],
    streaming: false,
    botId: "snark",
  });

  assert.deepEqual(
    model.items.map((item) => item.kind),
    ["text", "toolrun", "text"],
  );
  assert.equal(model.items[0].kind === "text" ? model.items[0].text : "", "first");
  assert.equal(model.items[2].kind === "text" ? model.items[2].text.trim() : "", "second");
});

test("buildTurnModel nests child calls under their parent", () => {
  const parent = call({
    key: "parent",
    name: "Agent",
    toolUseId: "parent-tool",
    textOffset: 0,
  });
  const child = call({
    key: "child",
    index: 1,
    name: "Read",
    toolUseId: "child-tool",
    parentToolUseId: "parent-tool",
    textOffset: 0,
  });
  const model = buildTurnModel({
    content: "done",
    calls: [parent, child],
    streaming: false,
    botId: "snark",
  });

  assert.equal(model.items.filter((item) => item.kind === "toolrun").length, 1);
  assert.deepEqual(model.childrenByParent.get("parent-tool")?.map((item) => item.key), ["child"]);
});

test("buildTurnModel anchors one agent report right after each spawn group", () => {
  const agentA = call({ key: "a", name: "Agent", toolUseId: "agent-a", textOffset: 0, createdAt: "2026-08-06T12:00:01Z" });
  const agentB = call({ key: "b", name: "Agent", toolUseId: "agent-b", textOffset: 0, createdAt: "2026-08-06T12:00:02Z" });
  const child = call({ key: "child", name: "Read", toolUseId: "read-1", parentToolUseId: "agent-a", textOffset: 0, createdAt: "2026-08-06T12:00:03Z" });
  const after = call({ key: "after", name: "Bash", toolUseId: "bash-1", textOffset: 0, createdAt: "2026-08-06T12:05:00Z" });
  const model = buildTurnModel({
    content: "Spawning.\n\nAgents reported back.",
    calls: [agentA, agentB, child, after],
    streaming: true,
    botId: "snark",
  });

  // Content that streams after the agents lands BELOW the report, never above it.
  assert.deepEqual(model.items.map((item) => item.kind), ["toolrun", "agentReport", "toolrun", "text"]);
  const report = model.items[1];
  assert.equal(report.kind, "agentReport");
  assert.deepEqual(report.kind === "agentReport" ? report.calls.map((c) => c.toolUseId) : [], ["agent-a", "agent-b"]);
  const firstRun = model.items[0];
  assert.deepEqual(firstRun.kind === "toolrun" ? firstRun.calls.map((c) => c.call.key) : [], ["a", "b"]);
});

test("buildTurnModel emits no agent report without a bot", () => {
  const model = buildTurnModel({
    content: "",
    calls: [call({ name: "Agent", toolUseId: "agent-a", textOffset: 0 })],
    streaming: false,
  });
  assert.equal(model.items.some((item) => item.kind === "agentReport"), false);
});

test("buildTurnModel keys tool runs by stable tool id across source handoff", () => {
  const keysFor = (sourceKey: string, messageId: string) => {
    const model = buildTurnModel({
      content: "",
      calls: [
        call({ key: sourceKey, messageId, toolUseId: "toolu_a" }),
        call({ key: `${sourceKey}-2`, messageId, toolUseId: "toolu_b", index: 1 }),
      ],
      streaming: false,
    });
    const run = model.items.find((item) => item.kind === "toolrun");
    return run?.kind === "toolrun" ? run.calls.map((c) => c.key) : [];
  };
  // Live SSE upsert key vs persisted history key for the SAME calls.
  const live = keysFor("stream:pending:1791290000000:0:Bash:abc", "pending");
  const persisted = keysFor("turn-1:message-1:1:0:Bash:call_1", "message-1");
  assert.deepEqual(live, ["toolu_a", "toolu_b"]);
  assert.deepEqual(persisted, live);
});

test("buildTurnModel disambiguates duplicate tool ids", () => {
  const model = buildTurnModel({
    content: "",
    calls: [call({ toolUseId: "toolu_x" }), call({ toolUseId: "toolu_x", index: 1 })],
    streaming: false,
  });
  const run = model.items.find((item) => item.kind === "toolrun");
  assert.deepEqual(run?.kind === "toolrun" ? run.calls.map((c) => c.key) : [], ["toolu_x", "toolu_x#1"]);
});

test("buildTurnModel anchors an AskUserQuestion at its own timeline slot", () => {
  const model = buildTurnModel({
    content: "before ask\n\nafter answer",
    calls: [
      call({ toolUseId: "toolu_bash", textOffset: 0 }),
      call({ toolUseId: "toolu_ask", name: "mcp__bawthub__AskUserQuestion", index: 1, textOffset: 10 }),
      call({ toolUseId: "toolu_read", name: "Read", index: 2, textOffset: 10 }),
    ],
    streaming: false,
  });
  assert.deepEqual(
    model.items.map((item) => item.kind === "question" ? `question:${item.key}` : item.kind),
    ["toolrun", "text", "question:toolu_ask", "toolrun", "text"],
  );
});

const steerItem: TurnRenderItem = {
  kind: "interrupt",
  start: 0,
  interrupt: { offset: 0, message: { id: "steer-1", role: "user", content: "it's actually brave" } },
};

test("a live turn ending on a steer needs one trailing shell", () => {
  assert.equal(needsTrailingShell({ streaming: true, items: [steerItem], hasTrailingThought: false }), true);
});

test("thinking after a steer shares the post-steer shell instead of adding a second", () => {
  // Regression: the steer shell and the thinking shell were pushed separately,
  // and with inline reasoning hidden while streaming both showed as bare "…".
  assert.equal(needsTrailingShell({ streaming: true, items: [steerItem], hasTrailingThought: true }), true);
});

test("thinking with no text bubble to ride in keeps its shell after a tool run", () => {
  const { items } = buildTurnModel({ content: "", calls: [call({ textOffset: 0 })], streaming: true, botId: "al" });
  assert.deepEqual(items.map((item) => item.kind), ["toolrun"]);
  assert.equal(needsTrailingShell({ streaming: true, items, hasTrailingThought: true }), true);
});

test("a committed turn ending on a steer needs no trailing shell", () => {
  assert.equal(needsTrailingShell({ streaming: false, items: [steerItem], hasTrailingThought: false }), false);
});

test("a live turn ending on text needs no trailing shell", () => {
  const text: TurnRenderItem = { kind: "text", text: "Checking", start: 0 };
  assert.equal(needsTrailingShell({ streaming: true, items: [steerItem, text], hasTrailingThought: false }), false);
});
