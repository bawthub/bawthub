import assert from "node:assert/strict";
import { test } from "node:test";
import { parseOpsNotification } from "./opsNotifications";
import { defaultNotificationRecipients } from "./notificationRecipients";

const finished = {
  jobId: "job-1", phase: "finished", userId: "test-user", operation: "bawthub.release-prod",
  title: "Lost: Release prod", body: "Took 2 min 3 s. Job job-1.", state: "lost", severity: "critical",
};

test("TASK-1183: a finished job is one ops-sourced row keyed on job and phase", () => {
  assert.deepEqual(parseOpsNotification(finished), {
    userId: "test-user", botId: "ops", turnId: "ops-job-job-1-finished",
    title: "Lost: Release prod", body: "Took 2 min 3 s. Job job-1.", severity: "CRITICAL", kind: "other",
    metadata: { type: "ops_job", jobId: "job-1", operation: "bawthub.release-prod", phase: "finished", state: "lost" },
  });
});

test("TASK-1183: severities map to the bell scale; a start is its own key", () => {
  for (const [severity, expected] of [["info", "INFO"], ["warning", "WARNING"], ["critical", "CRITICAL"]]) {
    const row = parseOpsNotification({ ...finished, severity });
    assert.ok(!("error" in row));
    assert.equal(row.severity, expected);
  }
  const start = parseOpsNotification({ ...finished, phase: "started", state: "running", severity: "info" });
  assert.ok(!("error" in start));
  assert.equal(start.turnId, "ops-job-job-1-started");
});

test("TASK-1183: a missing user stays null for the route to resolve", () => {
  for (const userId of [null, undefined]) {
    const row = parseOpsNotification({ ...finished, userId });
    assert.ok(!("error" in row));
    assert.equal(row.userId, null);
  }
});

test("TASK-1183: malformed entries are refused", () => {
  for (const patch of [
    { jobId: "" }, { jobId: "a/b" }, { phase: "middle" }, { userId: "_anonymous" }, { userId: "default" },
    { operation: "../x" }, { state: "queued" }, { state: "running" }, { severity: "low" },
    { title: "" }, { body: "  " }, { title: "x".repeat(201) },
  ]) {
    assert.ok("error" in parseOpsNotification({ ...finished, ...patch }), JSON.stringify(patch));
  }
  assert.ok("error" in parseOpsNotification(null));
  assert.ok("error" in parseOpsNotification([finished]));
});

const directory = (ids: string[] | Error) => ({
  list: async () => {
    if (ids instanceof Error) throw ids;
    return ids;
  },
});

test("TASK-1183: default recipients are every real user, or the configured one; never a guess", async () => {
  assert.deepEqual(await defaultNotificationRecipients(directory(["alice", "bob"]), {}), ["alice", "bob"]);
  assert.deepEqual(await defaultNotificationRecipients(directory([]), {}), []);
  assert.deepEqual(await defaultNotificationRecipients(directory(["alice", "bob"]), { NOTIFICATION_ENTITY_ID: " bob " }), ["bob"]);
  assert.deepEqual(await defaultNotificationRecipients(directory(["alice"]), { NOTIFICATION_ENTITY_ID: "default" }), ["alice"]);
  await assert.rejects(defaultNotificationRecipients(directory(new Error("down")), {}), /down/);
});
