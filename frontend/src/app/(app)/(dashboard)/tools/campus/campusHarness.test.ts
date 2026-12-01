import { test } from "node:test";
import assert from "node:assert/strict";
import { EMPTY_CAMPUS, applyEvent, applySnapshot, parseCampusEvent, type CampusSnapshot } from "./campusModel";
import { codexMismatch, isBehind, slotsFor, versionLines } from "./campusHarness";

const ROW = { slot: "h1", backend: "codex", status: "running", started_at: "t",
  versions: { harness: { "openai-codex-cli-bin": "0.40.0", "openai-codex": "1.2.0" } } };

function snap(): CampusSnapshot {
  return {
    seq: 5, ts: "t", pool_configured: true, bots: [], houses: [],
    harness: { slots: [ROW], latest: { packages: { "openai-codex-cli-bin": { version: "0.41.0", observed_at: null } }, claude_cli: null },
      declared: { codex_client_version: "0.39.0" } },
  };
}

test("snapshot installs slots, latest and declared codex version", () => {
  const s = applySnapshot(EMPTY_CAMPUS, snap());
  const [row] = slotsFor(s.harness, "h1");
  assert.equal(row.status, "running");
  const cli = versionLines(row, s.harness.latest).find((l) => l.name === "openai-codex-cli-bin")!;
  assert.deepEqual([cli.running, cli.latest, cli.behind], ["0.40.0", "0.41.0", true]);
  assert.match(codexMismatch(row, s.harness.declaredCodex)!, /declares codex 0\.39\.0/);
});

test("older backend snapshot leaves harness unavailable", () => {
  const old = snap();
  delete old.harness;
  assert.equal(applySnapshot(EMPTY_CAMPUS, old).harness.slots, null);
});

test("frames update a slot and latest in seq order", () => {
  let s = applySnapshot(EMPTY_CAMPUS, snap());
  const down = parseCampusEvent({ _type: "harness_versions_changed", event_id: "a", seq: 6, ts: "t", slot: "h1", backend: "codex", status: "unknown", versions: null, started_at: null });
  assert.ok(down);
  const r = applyEvent(s, down, true);
  assert.deepEqual([r.moves, r.gap], [[], false]);
  s = r.state;
  assert.equal(slotsFor(s.harness, "h1")[0].status, "unknown");
  const latest = parseCampusEvent({ _type: "harness_latest_changed", event_id: "b", seq: 7, ts: "t", latest: { packages: {}, claude_cli: null } });
  s = applyEvent(s, latest!, true).state;
  assert.deepEqual(s.harness.latest?.packages, {});
  assert.equal(parseCampusEvent({ _type: "harness_versions_changed", event_id: "c", seq: 8 }), null);
});

test("version comparison", () => {
  assert.equal(isBehind("0.9.0", "0.10.0"), true);
  assert.equal(isBehind("1.0.0", "1.0.0"), false);
  assert.equal(isBehind(null, "1.0.0"), false);
  // A stale weekly "latest" older than the running build is not an update.
  assert.equal(isBehind("0.170.0", "0.169.0"), false);
  assert.equal(isBehind("2.1.326", "2.1.317"), false);
});

test("PEP 440 ordering: pre/dev/post/local releases (review cmwm92lc)", () => {
  assert.equal(isBehind("1.0.0rc1", "1.0.0"), true);
  assert.equal(isBehind("1.0.0.dev1", "1.0.0"), true);
  assert.equal(isBehind("1.0.0.dev1", "1.0.0a1"), true);
  assert.equal(isBehind("1.0.0a2", "1.0.0b1"), true);
  assert.equal(isBehind("1.0.0", "1.0.0.post1"), true);
  assert.equal(isBehind("1.0.0.post1", "1.0.0"), false);
  assert.equal(isBehind("1.0", "1.0.0"), false);
  assert.equal(isBehind("1.0.0+local", "1.0.0"), false);
  assert.equal(isBehind("0.2.180", "0.2.183"), true);
  assert.equal(isBehind("not a version", "1.0.0"), false);
});
