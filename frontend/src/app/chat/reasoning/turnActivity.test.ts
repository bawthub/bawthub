import assert from "node:assert/strict";
import { test } from "node:test";
import type { ToolActivityCall } from "../activity/agentActivity";
import { buildTurnActivity } from "./turnActivity";

const tool = (name: string, extra: Partial<ToolActivityCall> = {}): ToolActivityCall => ({
  key: `key-${name}`, turnId: "turn-a", messageId: "prompt-a", createdAt: "2026-10-12T00:00:00Z",
  index: 0, iteration: 0, name, arguments: {}, result: null, status: "pending", ...extra,
});
const input = { userMessageId: "prompt-a", turnId: "turn-a", reasoning: "" };

test("reasoning-only, tool-only, and known chronology", () => {
  const cases = [
    { name: "reasoning-only without offsets", reasoning: "Think", segments: undefined, calls: [], expected: ["reasoning"], ordered: false },
    { name: "tool-only with offset", reasoning: "", segments: undefined, calls: [tool("Read", { textOffset: 3 })], expected: ["tool"], ordered: true },
    { name: "reasoning ahead of tool", reasoning: "Think", segments: [{ offset: 0, text: "Think" }], calls: [tool("Read", { textOffset: 3 })], expected: ["reasoning", "tool"], ordered: true },
    { name: "tool ahead of reasoning", reasoning: "Think", segments: [{ offset: 8, text: "Think" }], calls: [tool("Read", { textOffset: 3 })], expected: ["tool", "reasoning"], ordered: true },
  ] as const;
  for (const c of cases) {
    const view = buildTurnActivity({ ...input, reasoning: c.reasoning, reasoningSegments: c.segments, calls: c.calls });
    assert.deepEqual(view.parts.map((part) => part.kind), c.expected, c.name);
    assert.equal(view.ordered, c.ordered, c.name);
  }
});

test("same-offset and missing-offset items do not claim chronology", () => {
  for (const offset of [0, undefined]) {
    const view = buildTurnActivity({ ...input, reasoning: "Think", reasoningSegments: [{ offset: 0, text: "Think" }], calls: [tool("Read", { textOffset: offset })] });
    assert.equal(view.ordered, false);
    assert.equal(view.parts[0].kind, "reasoning");
  }
});

test("reload loses segment chronology but retains the full text and tool", () => {
  const view = buildTurnActivity({ ...input, reasoning: "Full saved text", calls: [tool("Read", { status: "completed", textOffset: 4 })] });
  assert.equal(view.ordered, false);
  assert.equal(view.parts[0].kind, "reasoning");
  if (view.parts[0].kind === "reasoning") assert.equal(view.parts[0].text, "Full saved text");
});

test("incomplete resume segments use the full flattened text instead of truncating it", () => {
  const view = buildTurnActivity({ ...input, reasoning: "BeforeAfter", reasoningSegments: [{ offset: 0, text: "Before" }], calls: [tool("Read")] });
  assert.equal(view.ordered, false);
  assert.equal(view.parts.length, 2);
  if (view.parts[0].kind === "reasoning") assert.equal(view.parts[0].text, "BeforeAfter");
});

test("concurrent turns and AskUserQuestion stay out of this turn's activity", () => {
  const view = buildTurnActivity({
    ...input, calls: [
      tool("Read"),
      tool("Other", { key: "other", messageId: "prompt-b", turnId: "turn-b" }),
      tool("AskUserQuestion", { key: "ask" }),
    ],
  });
  assert.deepEqual(view.calls.map((call) => call.name), ["Read"]);
});

test("projection keys follow stable tool identity across live-to-history handoff", () => {
  const cases = [
    { name: "SDK tool ID", live: tool("Read", { key: "stream-key", toolUseId: "sdk-1", callId: "stream-call" }),
      saved: tool("Read", { key: "persisted-key", toolUseId: "sdk-1", callId: "persisted-call" }), expected: "sdk-1" },
    { name: "call ID without SDK ID", live: tool("Bash", { key: "stream-key", callId: "call-1" }),
      saved: tool("Bash", { key: "persisted-key", callId: "call-1" }), expected: "call-1" },
    { name: "legacy slot without IDs", live: tool("Edit", { key: "stream-key" }),
      saved: tool("Edit", { key: "persisted-key" }), expected: "turn-a:0:0:Edit" },
  ];
  for (const { name, live, saved, expected } of cases) {
    for (const call of [live, saved]) {
      const view = buildTurnActivity({ ...input, calls: [call] });
      assert.equal(view.parts.length, 1, name);
      assert.equal(view.parts[0].key, expected, `${name}: ${call.key}`);
    }
  }
});

test("explicit turn identity wins over a shared prompt; missing turn identity falls back to prompt", () => {
  const cases = [
    { name: "matching turn and prompt", selectedTurnId: "turn-a", call: tool("Read"), included: true },
    { name: "other turn sharing prompt", selectedTurnId: "turn-a", call: tool("Bash", { turnId: "turn-b" }), included: false },
    { name: "selected turn with mismatched prompt", selectedTurnId: "turn-a", call: tool("Edit", { messageId: "prompt-b" }), included: true },
    { name: "unidentified call with matching prompt", selectedTurnId: "turn-a", call: tool("Read", { turnId: "" }), included: true },
    { name: "unidentified call with other prompt", selectedTurnId: "turn-a", call: tool("Read", { turnId: "", messageId: "prompt-b" }), included: false },
    { name: "no selected turn falls back to prompt", selectedTurnId: undefined, call: tool("Read", { turnId: "turn-b" }), included: true },
    { name: "no selected turn rejects other prompt", selectedTurnId: undefined, call: tool("Read", { messageId: "prompt-b" }), included: false },
  ];
  for (const { name, selectedTurnId, call, included } of cases) {
    const view = buildTurnActivity({ ...input, turnId: selectedTurnId, calls: [call] });
    assert.deepEqual(view.calls.map((item) => item.name), included ? [call.name] : [], name);
  }
});

test("duplicate live and persisted tool snapshots coalesce; error and interruption survive", () => {
  const view = buildTurnActivity({ ...input, calls: [
    tool("Bash", { key: "live", callId: "call-1" }),
    tool("Bash", { key: "persisted", callId: "call-1", status: "completed", error: true }),
    tool("Edit", { status: "interrupted", index: 1 }),
  ] });
  assert.equal(view.calls.length, 2);
  assert.equal(view.calls[0].status, "completed");
  assert.equal(view.calls[0].error, true);
  assert.equal(view.calls[1].status, "interrupted");
});
