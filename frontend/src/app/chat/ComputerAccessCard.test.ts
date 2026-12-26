import assert from "node:assert/strict";
import { test } from "node:test";
import { asksForComputer, isComputerAccessRequestName } from "./ComputerAccessCard";
import type { ToolActivityCall } from "./activity/agentActivity";

const call = (result: unknown, status = "completed") => ({
  id: "1", name: "mcp__bawthub__computer_access_request", arguments: { purpose: "read a file" }, result: JSON.stringify(result), status,
}) as unknown as ToolActivityCall;

test("only the bawthub tool is a computer request", () => {
  assert.equal(isComputerAccessRequestName("mcp__bawthub__computer_access_request"), true);
  assert.equal(isComputerAccessRequestName("computer_access_changed"), false);
});

test("the question shows when it was put to the person, never for a refusal", () => {
  assert.equal(asksForComputer(call({ status: "requested" })), true);
  assert.equal(asksForComputer(call({ status: "already_on" })), true);
  assert.equal(asksForComputer(call({ status: "unauthorized" })), false);
  assert.equal(asksForComputer(call({ status: "unavailable" })), false);
});
