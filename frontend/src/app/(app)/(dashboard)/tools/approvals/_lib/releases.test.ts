import assert from "node:assert/strict";
import test from "node:test";

import { approvedSource, getRelease, getReleaseJob, listReleases, releaseState, releaseStatus, shortIdentity } from "./releases";

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

test("release history uses bounded server pagination through the read-only proxy", async () => {
  const original = globalThis.fetch;
  const requests: string[] = [];
  globalThis.fetch = async (input, init) => {
    requests.push(String(input));
    assert.equal(init?.cache, "no-store");
    assert.equal(init?.method, undefined);
    return json({ releases: [{ id: "r1" }], total: 26, limit: 25, offset: 25 });
  };
  try {
    const page = await listReleases(25);
    assert.equal(page.total, 26);
    assert.deepEqual(requests, ["/api/chat/proxy/v1/ops/releases?limit=25&offset=25"]);
  } finally { globalThis.fetch = original; }
});

test("release history rejects legacy/unbounded pagination instead of claiming complete history", async () => {
  const original = globalThis.fetch;
  globalThis.fetch = async () => json({ releases: [], total: 1 });
  try { await assert.rejects(listReleases(0), /unexpected pagination/); }
  finally { globalThis.fetch = original; }
});

test("detail returns durable event timeline and fetches exact parent/child jobs without mutations", async () => {
  const original = globalThis.fetch;
  const requests: string[] = [];
  globalThis.fetch = async (input, init) => {
    requests.push(String(input));
    assert.equal(init?.method, undefined);
    if (String(input).includes("/ops/releases/")) return json({ id: "release-1", events: [{ id: "event-1", sequence: 1 }] });
    return json({ id: "job-1", operation: "bawthub.release-prod", state: "running" });
  };
  try {
    assert.equal((await getRelease("release-1")).events?.[0].sequence, 1);
    assert.equal((await getReleaseJob("job-1")).id, "job-1");
    assert.deepEqual(requests, [
      "/api/chat/proxy/v1/ops/releases/release-1",
      "/api/chat/proxy/v1/ops/jobs/job-1?output_tail_bytes=4096",
    ]);
  } finally { globalThis.fetch = original; }
});

test("mismatched job/release details and missing timelines are not treated as verified", async () => {
  const original = globalThis.fetch;
  try {
    globalThis.fetch = async () => json({ id: "different", events: [] });
    await assert.rejects(getRelease("release-1"), /without its event timeline/);
    await assert.rejects(getReleaseJob("job-1"), /did not match/);
    globalThis.fetch = async () => json({ id: "release-1" });
    await assert.rejects(getRelease("release-1"), /without its event timeline/);
  } finally { globalThis.fetch = original; }
});

test("state copy never calls a built image deployed and marks unknown outcomes as unsafe to retry", () => {
  assert.match(releaseState("build_complete").note, /not yet deployed/);
  assert.equal(releaseState("queued").label, "Queued");
  assert.equal(releaseState("dispatching").label, "Dispatching build");
  assert.equal(releaseState("building").label, "Building");
  assert.equal(releaseState("recovering").label, "Recovering build");
  assert.equal(releaseState("deploying").label, "Deploying");
  assert.match(releaseState("lost_requires_inspection").note, /Never retry blindly/);
  assert.match(releaseState("deployed").note, /not a live health check/);
  assert.equal(shortIdentity("sha256:0123456789abcdef", 8), "01234567");
  assert.equal(approvedSource({ release_plan: { expected_sha: "approved-head" } }), "approved-head");
});

test("a release held by a live call reads as waiting, until it ends", () => {
  const held = { state: "deploying", terminal: false, error_code: "live_call" };
  assert.equal(releaseStatus(held).label, "Waiting for a call to end");
  assert.match(releaseStatus(held).tone, /amber/);
  assert.deepEqual(releaseStatus({ ...held, error_code: null }), releaseState("deploying"));
  assert.deepEqual(releaseStatus({ ...held, state: "deploy_declined", terminal: true }), releaseState("deploy_declined"));
});
