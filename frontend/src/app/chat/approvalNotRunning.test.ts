import assert from "node:assert/strict";
import { describe, it } from "node:test";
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

describe("TASK-1364: an approval belongs to the turn that asked", () => {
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
