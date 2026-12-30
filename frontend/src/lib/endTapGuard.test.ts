import assert from "node:assert/strict";
import test from "node:test";
import { endTapBlockedBy } from "./endTapGuard";

const box = { left: 320, top: 826, right: 352, bottom: 858 };
const at = (x: number, y: number, o: Partial<Parameters<typeof endTapBlockedBy>[0]> = {}) =>
  endTapBlockedBy({ press: { at: 5000, x, y, target: null }, box, onButton: true, shownAt: 0, now: 5080, detail: 1, ...o });

test("TASK-3892: a press on End ends the call", () => {
  assert.equal(at(336, 842), null);
});

test("TASK-4539: a press a little past End's edge ends the call, but not on the side of the button before it", () => {
  assert.equal(at(341, 859), null, "Nick-sized miss: 1 px below");
  assert.equal(at(358, 820), null);
  assert.equal(at(361, 824), null, "TASK-4543: 9 px right of it, by the screen's edge");
  assert.equal(at(366, 842), "press-elsewhere");
  assert.equal(at(318, 842), "press-elsewhere");
});

test("TASK-3892: a tap near End that the phone hands to it is ignored", () => {
  assert.equal(at(336, 866), "press-elsewhere", "just below it");
  assert.equal(at(336, 800, { onButton: false }), "press-elsewhere");
  assert.equal(at(336, 842, { onButton: false }), "press-elsewhere", "the press began on what was there before");
});

test("TASK-3892: a tap as End appears under the finger is ignored", () => {
  assert.equal(at(336, 842, { shownAt: 4800 }), "just-appeared");
  assert.equal(at(336, 842, { shownAt: 4500 }), null);
});

test("TASK-3892: keyboard and screen reader clicks still end the call", () => {
  assert.equal(at(10, 10, { detail: 0, onButton: false }), null);
  assert.equal(at(10, 10, { press: null, onButton: false }), null);
  assert.equal(at(10, 10, { now: 9000, onButton: false }), null, "an old press elsewhere doesn't count");
});
