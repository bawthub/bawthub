import assert from "node:assert/strict";
import test from "node:test";
import { assistLiveLine, deriveAssistLive, toolPhrase, type AssistLiveInput } from "./assistLive";
import type { ToolActivityCall } from "../../chat/activity/agentActivity";

const call = (name: string, status: ToolActivityCall["status"]) => ({ name, status }) as ToolActivityCall;
const base: AssistLiveInput = {
  messageId: "mine",
  queuedEntry: null,
  activeTurns: [],
  turnToMessageId: {},
  completedTurns: [],
  activityByMessageId: {},
  partialResponse: "",
};

test("queued behind another turn: says so and names what that turn is running", () => {
  const live = deriveAssistLive({
    ...base,
    queuedEntry: { waitReason: { kind: "turn_running", gate: null } },
    activeTurns: ["t-other"],
    turnToMessageId: { "t-other": "theirs" },
    activityByMessageId: { theirs: [call("Bash", "completed"), call("mcp__bawthub__web_search", "pending")] },
  });
  assert.equal(live.queued, true);
  assert.equal(live.busyElsewhere, true);
  assert.equal(assistLiveLine(live, "Helper"), "Helper is finishing another turn, searching the web. Yours is next.");
});

test("once its own turn runs, it is no longer queued and shows its own tool and text", () => {
  const live = deriveAssistLive({
    ...base,
    queuedEntry: { waitReason: { kind: "turn_running", gate: null } },
    activeTurns: ["t-mine"],
    turnToMessageId: { "t-mine": "mine" },
    activityByMessageId: { mine: [call("Read", "pending")] },
    partialResponse: "Hi there",
  });
  assert.deepEqual([live.queued, live.ownTurnActive, live.tool, live.replyText], [false, true, "Read", "Hi there"]);
  assert.equal(assistLiveLine(live, "Helper"), "Helper is reading files…");
});

test("its own turn completing is reported, and a system hold keeps the system wording", () => {
  assert.equal(deriveAssistLive({ ...base, turnToMessageId: { t1: "mine" }, completedTurns: ["t1"] }).ownTurnDone, true);
  const held = deriveAssistLive({ ...base, queuedEntry: { waitReason: { kind: "system_hold", gate: "freeze" } } });
  assert.equal(assistLiveLine(held, "Helper"), "Held · system is frozen");
  assert.equal(toolPhrase("custom_tool"), "using custom tool");
});
