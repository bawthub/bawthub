/**
 * TASK-3605: the short readings tool cards lead with: failed gate steps, the
 * log lines that explain a result, and what a page snapshot shows.
 */

import assert from "node:assert/strict";
import test from "node:test";
import { gateSteps, logExcerpt, parseOpsJob } from "./opsResults";
import { snapshotDigest } from "./browserResults";

test("gate steps read from the error line, failed ones first", () => {
  assert.deepEqual(gateSteps("app abc123 gate: FAILED lint=ok, unit-tests=exit 2, build=ok"), [
    { name: "unit-tests", result: "exit 2", ok: false },
    { name: "lint", result: "ok", ok: true },
    { name: "build", result: "ok", ok: true },
  ]);
  assert.deepEqual(gateSteps("connection refused"), []);
  assert.deepEqual(gateSteps(undefined), []);
});

test("the log excerpt starts at the failure, or shows the last lines when nothing failed", () => {
  const passing = Array.from({ length: 30 }, (_, i) => `ok ${i} - case ${i}`).join("\n");
  const failing = `${passing}\n# tests 31\n# fail 1\nrunner: 1 failing test(s):\n  not ok - widget renders\n    at widget.test.ts:4\nmake: *** Error 1`;
  assert.equal(logExcerpt(failing), "runner: 1 failing test(s):\n  not ok - widget renders\n    at widget.test.ts:4\nmake: *** Error 1");
  assert.equal(logExcerpt(passing).split("\n").length, 6);
  assert.match(logExcerpt(passing), /ok 29 - case 29$/);
});

test("ops_job_cancel's wrapped job reads as the job, stopping", () => {
  const job = parseOpsJob({ outcome: "stopping", job: { job_id: "j1", operation: "app.test-run", state: "running" } });
  assert.equal(job?.operation, "app.test-run");
  assert.equal(job?.cancelOutcome, "stopping");
  assert.equal(parseOpsJob({ job_id: "j2", operation: "app.deploy", state: "succeeded" })?.cancelOutcome, undefined);
});

test("a snapshot digest keeps headings, text and named controls, not anonymous nodes", () => {
  const yaml = [
    "- generic [ref=e1]:",
    "  - link \"Home\" [ref=e2] [cursor=pointer]:",
    "    - /url: /",
    "  - generic [ref=e3]: Home",
    "  - heading \"404\" [level=1] [ref=e4]",
    "  - paragraph [ref=e5]: Page not found",
    "  - button \"Retry\" [ref=e6]",
    "  - button [ref=e7]",
  ].join("\n");
  assert.deepEqual(snapshotDigest(yaml), {
    text: [{ heading: true, line: "404" }, { heading: false, line: "Page not found" }],
    controls: [{ role: "link", name: "Home" }, { role: "button", name: "Retry" }],
  });
});
