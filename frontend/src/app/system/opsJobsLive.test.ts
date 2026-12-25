import { strict as assert } from "node:assert";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { applyOpsJobsLive, keepNewerLiveJobs, parseOpsJobsLive } from "./opsJobsLive";
import type { OpsJob } from "../(app)/(dashboard)/tools/approvals/_lib/types";

const job = { id: "job-1", state: "running" } as unknown as OpsJob;

test("TASK-3183: an ops_jobs_live frame replaces the live list with its rows", () => {
  const event = parseOpsJobsLive({ _type: "ops_jobs_live", as_of: 10, jobs: [job] })!;
  assert.deepEqual(applyOpsJobsLive({ jobs: [], as_of: 5 }, event), { jobs: [job], as_of: 10 });
  assert.deepEqual(applyOpsJobsLive(undefined, event), { jobs: [job], as_of: 10 });
});

test("TASK-3183: null rows ask for a reload; an older replay changes nothing", () => {
  const current = { jobs: [job], as_of: 20 };
  assert.equal(applyOpsJobsLive(current, { as_of: 30, jobs: null }), "reload");
  assert.equal(applyOpsJobsLive(current, { as_of: 10, jobs: [] }), current);
});

test("TASK-3183: malformed frames are ignored", () => {
  assert.equal(parseOpsJobsLive({ _type: "ops_jobs_live", jobs: [] }), null);
  assert.equal(parseOpsJobsLive({ _type: "state_changed", as_of: 1, jobs: [] }), null);
  assert.equal(parseOpsJobsLive({ _type: "ops_jobs_live", as_of: 1, jobs: "x" }), null);
});

test("TASK-3183: the live jobs query reloads only on resync, never per system event or topic", () => {
  const src = readFileSync(new URL("./useLiveOpsJobs.ts", import.meta.url), "utf8");
  assert.doesNotMatch(src, /useLiveRefresh|systemKinds|stateTopics|approvals:refresh|ops-jobs:refresh|refetchInterval/);
  assert.match(src, /onAppResync\(reload[,)]/);
});

test("codex r1 blocker 2: a read older than a cached frame keeps the frame", () => {
  const streamed = { jobs: [job], as_of: 30 };
  assert.equal(keepNewerLiveJobs({ jobs: [], as_of: 20 }, streamed), streamed);
  const fresh = { jobs: [], as_of: 40 };
  assert.equal(keepNewerLiveJobs(fresh, streamed), fresh);
  assert.equal(keepNewerLiveJobs(fresh, undefined), fresh);
});
