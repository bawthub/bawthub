import assert from "node:assert/strict";
import test from "node:test";
import { createUserDirectory, isWellFormedUserId, parseUserIds, UserDirectoryUnavailable } from "./userDirectory";

function clock(start = 1_000_000) {
  let now = start;
  return { now: () => now, advance: (ms: number) => { now += ms; } };
}

test("only well-formed, non-reserved ids are users", () => {
  for (const id of ["operator", "alice.b", "a_1-2", "A"]) assert.equal(isWellFormedUserId(id), true, id);
  for (const id of ["", " operator", "operator ", "-x", ".x", "a/b", "default", "system", "x".repeat(129), 7, null]) {
    assert.equal(isWellFormedUserId(id), false, String(id));
  }
});

test("parseUserIds keeps pickable user rows and rejects malformed payloads", () => {
  assert.deepEqual(
    [...parseUserIds({ profiles: [
      { entity_type: "user", entity_id: "alice" },
      { entity_type: "bot", entity_id: "byte" },
      { entity_id: "bob" },
      { entity_type: "user", entity_id: "default" },
      { entity_type: "user", entity_id: "bad id" },
      null,
    ] })!].sort(),
    ["alice", "bob"],
  );
  assert.equal(parseUserIds({}), null);
  assert.equal(parseUserIds(null), null);
  assert.equal(parseUserIds({ profiles: "nope" }), null);
});

test("service profiles are not selectable subjects, irrespective of their name", async () => {
  const ids = parseUserIds({ profiles: [
    { entity_type: "user", entity_id: "alex", is_service: true },
    { entity_type: "user", entity_id: "dns-watchdog", is_service: false },
    { entity_type: "user", entity_id: "legacy" },
    { entity_type: "user", entity_id: "malformed", is_service: null },
  ] })!;
  const directory = createUserDirectory(async () => ids);
  assert.equal(await directory.has("alex"), false);
  assert.equal(await directory.has("dns-watchdog"), true);
  assert.deepEqual(await directory.list(), ["dns-watchdog", "legacy"]);
});

test("caches for 60s and shares one in-flight load", async () => {
  const time = clock();
  let loads = 0;
  const directory = createUserDirectory(async () => { loads += 1; return new Set(["alice"]); }, time.now);
  assert.deepEqual(await Promise.all([directory.has("alice"), directory.size(), directory.list()]), [true, 1, ["alice"]]);
  assert.equal(loads, 1);
  time.advance(59_000);
  await directory.has("alice");
  assert.equal(loads, 1);
  time.advance(2_000);
  await directory.has("alice");
  assert.equal(loads, 2);
  directory.invalidate();
  await directory.size();
  assert.equal(loads, 3);
});

test("a miss forces at most one refresh per 10s; malformed ids never load", async () => {
  const time = clock();
  let users = new Set(["alice"]);
  let loads = 0;
  const directory = createUserDirectory(async () => { loads += 1; return users; }, time.now);
  assert.equal(await directory.has("bob"), false);
  assert.equal(loads, 2); // initial + forced
  users = new Set(["alice", "bob"]);
  assert.equal(await directory.has("bob"), false, "second miss inside 10s does not refetch");
  assert.equal(loads, 2);
  time.advance(10_000);
  assert.equal(await directory.has("bob"), true, "a just-created user is accepted after the window");
  assert.equal(loads, 3);
  assert.equal(await directory.has("../etc"), false);
  assert.equal(await directory.has("default"), false);
  assert.equal(loads, 3);
});

test("fails closed when nothing can be loaded; keeps the last snapshot on a failed forced refresh", async () => {
  const time = clock();
  let fail = true;
  const directory = createUserDirectory(async () => {
    if (fail) throw new Error("llm-bawt down");
    return new Set(["alice"]);
  }, time.now);
  await assert.rejects(directory.has("alice"), UserDirectoryUnavailable);
  await assert.rejects(directory.size(), UserDirectoryUnavailable);
  fail = false;
  assert.equal(await directory.has("alice"), true);
  fail = true;
  assert.equal(await directory.has("bob"), false, "forced refresh failure is a miss, not a guess");
  assert.equal(await directory.has("alice"), true);
});

test("invalidate fences an in-flight pre-write load (TASK-1337 r1 blocker 2)", async () => {
  const pending: Array<(ids: Set<string>) => void> = [];
  const directory = createUserDirectory(() => new Promise((resolve) => pending.push(resolve)));
  const before = directory.size();
  directory.invalidate(); // a profile write succeeded while the read above was in flight
  pending[0](new Set()); // the pre-write read settles with the empty directory
  await new Promise((r) => setImmediate(r));
  assert.equal(pending.length, 2, "the stale result triggers a fresh load");
  pending[1](new Set(["alice"]));
  assert.equal(await before, 1, "a caller waiting across the write sees the post-write directory");
  assert.equal(await directory.size(), 1, "the stale empty snapshot was never cached");
  assert.equal(pending.length, 2);
});
