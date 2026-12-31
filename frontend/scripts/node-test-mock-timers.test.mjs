import assert from "node:assert/strict";
import test from "node:test";
import "./node-test-mock-timers.mjs";

const realSetTimeout = globalThis.setTimeout;
let left = [];

test("a test leaves timers behind that never fired", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "setInterval"] });
  left = [setTimeout(() => {}, 50), setInterval(() => {}, 60)];
});

test("clearing them in a later test leaves that test's own timers alone", (t) => {
  assert.equal(globalThis.setTimeout, realSetTimeout, "the real clock is back between tests");
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const fired = [];
  setTimeout((name) => fired.push(name), 100, "first");
  setTimeout((name) => fired.push(name), 200, "second");
  const cancelled = setTimeout((name) => fired.push(name), 300, "cancelled");
  left.forEach((handle) => clearTimeout(handle));
  clearTimeout(cancelled);
  t.mock.timers.tick(1_000);
  assert.deepEqual(fired, ["first", "second"]);
});
