import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";

import { useNotificationStore } from "@/lib/notifications/useNotificationStore";
import { serverErrorAlreadyShown } from "@/lib/requestError";
import { actionDone, actionFailed, resolutionDone } from "./actionNotices";
import { ApiError } from "@/lib/apiClient";
import { JobOutcomeError } from "./useGovernance";

const store = () => useNotificationStore.getState();

beforeEach(() => useNotificationStore.setState({ notifications: [], history: [] }));

test("a governance action confirmation toasts once and is recorded in Events", () => {
  actionDone("Rule created");
  assert.deepEqual(store().notifications.map((n) => [n.message, n.tone]), [["Rule created", "success"]]);
  assert.deepEqual(store().history.map((n) => [n.message, n.source]), [["Rule created", "governance"]]);
});

test("a failed action is toasted and recorded once with the server's message", () => {
  actionFailed(new ApiError("Slug already exists", 409, "Slug already exists"), "Save failed");
  assert.deepEqual(store().history.map((n) => [n.message, n.tone]), [["Slug already exists", "error"]]);
  assert.equal(store().notifications.length, 1);
});

test("a 5xx the global fetch notifier already showed is not shown a second time", () => {
  const err = new ApiError("boom", 502, "boom");
  assert.equal(serverErrorAlreadyShown(err), true);
  actionFailed(err, "Save failed");
  assert.equal(store().history.length, 0);
});

test("a dispatched job that failed is left to the ops job ledger, not duplicated", () => {
  actionFailed(new JobOutcomeError("job-1", "Job job-1: failed"), "Dispatch failed");
  assert.equal(store().history.length, 0);
});

test("a resolution the approval ledger records adds no second Events entry", () => {
  resolutionDone({ ok: true, status: "approved", continuation_dispatched: true });
  resolutionDone({ ok: true, status: "denied" });
  assert.equal(store().history.length, 0);
});

test("an already-resolved request, which the ledger never records, is reported once", () => {
  resolutionDone({ ok: true, status: "approved", already_resolved: true });
  assert.deepEqual(store().history.map((n) => [n.message, n.tone]), [
    ["Already resolved (approved); no new decision was made.", "info"],
  ]);
});

test("an unconfirmed or failed resolution still throws for the caller's error path", () => {
  assert.throws(() => resolutionDone({ ok: false }), /did not confirm/);
  assert.throws(() => resolutionDone({ ok: true, status: "approved", execution_error: "exit 1" }), /execution failed/);
  assert.equal(store().history.length, 0);
});
