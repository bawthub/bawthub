import assert from "node:assert/strict";
import test from "node:test";

import { genericResultFacts, opsHeadline, opsReceiptFacts, parseContinuationJob } from "./approvalContinuationView";

const receipt = {
  approval_request_id: "mcp-appr-1",
  job_id: "job-1",
  operation: "container.restart",
  state: "succeeded",
  terminal: true,
  exit_code: 0,
  args: { container: "worker-1" },
  caller: { bot_id: "snark" },
  submitted_at: "2026-10-28T10:57:37Z",
  dispatched_at: "2026-10-28T10:57:38Z",
  started_at: "2026-10-28T10:57:38Z",
  finished_at: "2026-10-28T10:57:47Z",
  quiesce: { gate_id: 20, members: [{ drained: true }, { drained: false }] },
  output_tail: "done",
};

test("ops headline names the catalog phrase plus args and the outcome, never the slug", () => {
  const job = parseContinuationJob(receipt);
  assert.ok(job);
  const headline = opsHeadline(job, { title: "Restart an allowlisted container", approval_prompt_prefix: "Restart container" });
  assert.deepEqual(headline, { target: "Restart container worker-1", outcome: "Succeeded · 9s", failed: false });
});

test("an argless op uses the catalog title", () => {
  const job = parseContinuationJob({ ...receipt, operation: "svc.restart-app", args: {} });
  assert.ok(job);
  assert.equal(opsHeadline(job, { title: "Restart the app", approval_prompt_prefix: "Restart app container" }).target, "Restart the app");
});

test("without a catalog row the slug's last segment is humanized", () => {
  const job = parseContinuationJob({ ...receipt, operation: "svc.restart-app", args: {} });
  assert.ok(job);
  const { target } = opsHeadline(job, null);
  assert.equal(target, "Restart app");
  assert.ok(!target.includes("svc."));
});

test("a nonzero exit is a failed outcome", () => {
  const job = parseContinuationJob({ ...receipt, state: "failed", exit_code: 2 });
  assert.ok(job);
  const headline = opsHeadline(job, null);
  assert.equal(headline.failed, true);
  assert.equal(headline.outcome, "Failed · exit 2 · 9s");
});

test("receipt facts carry ids, lifecycle times and quiesce", () => {
  assert.deepEqual(opsReceiptFacts(receipt), [
    ["Approval", "mcp-appr-1"],
    ["Job", "job-1"],
    ["Submitted", "2026-10-28T10:57:37Z"],
    ["Dispatched", "2026-10-28T10:57:38Z"],
    ["Started", "2026-10-28T10:57:38Z"],
    ["Finished", "2026-10-28T10:57:47Z"],
    ["Quiesce", "gate 20 · 1/2 turns drained"],
  ]);
});

test("non-ops results list their scalar fields", () => {
  assert.deepEqual(genericResultFacts({ status: "stored", id: 7, nested: { a: 1 }, empty: " " }), [
    ["Status", "stored"],
    ["Id", "7"],
  ]);
});
