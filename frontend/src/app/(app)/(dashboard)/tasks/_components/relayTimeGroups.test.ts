import assert from "node:assert/strict";
import test from "node:test";
import { groupRelayTimes } from "./relayTimeGroups";

const minute = 60_000;

test("screenshot time pairs share a fade; hours and days recede progressively", () => {
  const now = 10 * 86_400_000;
  const ages = [34, 38, 300, 307, 1260, 4320];
  const entries = ages.map((age, index) => ({ id: String(index), timestamp: now - age * minute }));
  const groups = groupRelayTimes(entries);
  const fades = entries.map((entry) => groups.get(entry.id)!.fade);
  assert.equal(fades[0], fades[1]);
  assert.equal(fades[2], fades[3]);
  assert.ok(fades[0] < fades[2]);
  assert.ok(fades[2] < fades[4]);
  assert.ok(fades[4] < fades[5]);
  assert.ok(fades.every((fade) => fade >= 0 && fade <= 0.8));
  // Only relative distances matter; no time-of-day / midnight discontinuity.
  const shifted = groupRelayTimes(entries.map((entry) => ({ ...entry, timestamp: entry.timestamp + 86_400_000 })));
  assert.deepEqual([...shifted], [...groups]);
});

test("handles empty, missing and identical timestamps without invalid fades", () => {
  assert.equal(groupRelayTimes([]).size, 0);
  const groups = groupRelayTimes([
    { id: "a", timestamp: minute },
    { id: "b", timestamp: minute },
    { id: "invalid", timestamp: NaN },
    { id: "infinite", timestamp: Infinity },
  ]);
  assert.equal(groups.size, 2);
  assert.equal(groups.get("a"), groups.get("b"));
  assert.equal(groups.get("a")!.fade, 0);
});

test("groups near-time bots without changing input order, even across rows", () => {
  const entries = [
    { id: "working", timestamp: 100 * minute },
    { id: "latest", timestamp: 200 * minute },
    { id: "peer", timestamp: 190 * minute },
    { id: "old", timestamp: 40 * minute },
  ];
  const groups = groupRelayTimes(entries);
  assert.deepEqual(entries.map((entry) => entry.id), ["working", "latest", "peer", "old"]);
  assert.equal(groups.get("latest")?.number, 1);
  assert.equal(groups.get("peer")?.number, 1);
  assert.equal(groups.get("latest")?.label, "Latest · 2 bots · within 10m");
  assert.equal(groups.get("working")?.number, 2);
  assert.equal(groups.get("old")?.number, 3);
  assert.match(groups.get("old")?.label ?? "", /gap · 1 bot/);
  assert.equal(groups.get("latest")?.fade, 0);
  assert.equal(groups.get("peer")?.fade, groups.get("latest")?.fade);
  assert.ok(groups.get("old")!.fade > groups.get("working")!.fade);
});

test("group boundaries use the newest member, not chain close pairs across hours", () => {
  const groups = groupRelayTimes([
    { id: "a", timestamp: 60 * minute },
    { id: "b", timestamp: 46 * minute },
    { id: "c", timestamp: 32 * minute },
    { id: "missing", timestamp: 0 },
  ]);
  assert.equal(groups.get("a")?.number, groups.get("b")?.number);
  assert.notEqual(groups.get("b")?.number, groups.get("c")?.number);
  assert.equal(groups.has("missing"), false);
});
