import assert from "node:assert/strict";
import test from "node:test";
import { terminalTurnStatus } from "./turnLogs";

test("turn-log statuses map onto turn_complete statuses, including aborted (TASK-1317)", () => {
  assert.equal(terminalTurnStatus({ status: "ok" }), "completed");
  assert.equal(terminalTurnStatus({ status: "aborted" }), "cancelled");
  assert.equal(terminalTurnStatus({ status: "failed" }), "error");
  assert.equal(terminalTurnStatus({ status: "timeout" }), "timeout");
});

test("live, cancelling, unfinished and unknown rows are not completion evidence", () => {
  assert.equal(terminalTurnStatus({ status: "streaming" }), null);
  assert.equal(terminalTurnStatus({ status: "cancelling", ended_at: "2026-10-23T22:33:15Z" }), null);
  assert.equal(terminalTurnStatus({ status: "aborted", ended_at: null }), null);
  assert.equal(terminalTurnStatus({ status: "mystery" }), null);
  assert.equal(terminalTurnStatus({}), null);
});
