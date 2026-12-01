import assert from "node:assert/strict";
import test from "node:test";
import { approvalGeneration, markApprovalEvent, mayApplyApprovalSnapshot } from "./approvalHydrationGuard";
import { useChatStore } from "./useChatStore";

test("unchanged bot snapshot may hydrate", () => {
  const before = {};
  assert.equal(mayApplyApprovalSnapshot("unchanged", approvalGeneration("unchanged"), before, before), true);
});
test("intervening required event prevents overwrite of newer approval", () => {
  const before = {};
  const generation = approvalGeneration("required");
  markApprovalEvent("required");
  assert.equal(mayApplyApprovalSnapshot("required", generation, before, before), false);
});
test("resolution of absent id invalidates snapshot even though store clear is no-op", () => {
  const bot = "absent-resolution";
  const before = useChatStore.getState().pendingApprovalsByBot[bot];
  const generation = approvalGeneration(bot);
  markApprovalEvent(bot);
  useChatStore.getState().clearPendingApproval(bot, { requestId: "missing" });
  assert.equal(useChatStore.getState().pendingApprovalsByBot[bot], before);
  assert.equal(mayApplyApprovalSnapshot(bot, generation, before, before), false);
});
test("store reference change protects local resolution and session clears", () => {
  const bot = "local-resolution";
  useChatStore.getState().setPendingApproval(bot, { requestId: "r", toolName: "Bash", arguments: {}, subject: "x", label: "", prompt: "", severity: "high", policyId: null, turnId: null, receivedAt: Date.now() });
  const before = useChatStore.getState().pendingApprovalsByBot[bot];
  const generation = approvalGeneration(bot);
  useChatStore.getState().clearPendingApproval(bot, { requestId: "r" });
  assert.equal(mayApplyApprovalSnapshot(bot, generation, before, useChatStore.getState().pendingApprovalsByBot[bot]), false);
});
