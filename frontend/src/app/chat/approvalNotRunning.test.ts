import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { countRunningToolCalls } from "./useChatBotState";
import { approvalBelongsToTurn } from "./reasoning/useTurnActivity";
import type { PendingApproval } from "./useChatStore";
import type { ToolActivityCall } from "./activity/agentActivity";

const approval = {
  requestId: "appr-1", toolUseId: "tu-1", toolName: "ops_run", arguments: {},
  subject: "", label: "", prompt: "", severity: "medium", policyId: null,
  turnId: "turn-old", triggerMessageId: "um-old", receivedAt: 0,
} as PendingApproval;

const call = (over: Partial<ToolActivityCall>) =>
  ({ messageId: "um", name: "x", status: "pending", ...over }) as ToolActivityCall;

describe("TASK-1364: a pending approval is not a running turn", () => {
  it("does not count the approval-hosted call as running", () => {
    const activity = { "um-old": [call({ toolUseId: "tu-1", turnId: "turn-old" })] };
    assert.equal(countRunningToolCalls(activity, { "appr-1": approval }), 0);
  });

  it("matches by approval request id too", () => {
    const activity = { um: [call({ toolUseId: "other", approvalRequestId: "appr-1" })] };
    assert.equal(countRunningToolCalls(activity, { "appr-1": approval }), 0);
  });

  it("still counts genuinely running tool calls", () => {
    const activity = {
      "um-old": [call({ toolUseId: "tu-1" })],
      "um-new": [call({ toolUseId: "tu-live" }), call({ toolUseId: "done", status: "success" as never })],
    };
    assert.equal(countRunningToolCalls(activity, { "appr-1": approval }), 1);
    assert.equal(countRunningToolCalls(activity, undefined), 2);
  });

  it("an older turn's approval does not mark a live turn as awaiting approval", () => {
    const live = { calls: [call({ toolUseId: "tu-1", turnId: "turn-old" })] };
    assert.equal(approvalBelongsToTurn(approval, live, "um-new", "turn-new"), false);
    // Same user message (steer) but a different turn still doesn't match.
    assert.equal(approvalBelongsToTurn(approval, live, "um-old", "turn-new"), false);
  });

  it("the turn actually blocked on the approval shows as awaiting it", () => {
    assert.equal(approvalBelongsToTurn(approval, { calls: [] }, "um-old", "turn-old"), true);
    assert.equal(approvalBelongsToTurn({ ...approval, turnId: null }, { calls: [] }, "um-old"), true);
  });
});
