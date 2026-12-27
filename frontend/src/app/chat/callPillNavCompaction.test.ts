/** TASK-3047: the menu drops to icons before the call pill would cover it, and doesn't flip back and forth. */
import assert from "node:assert/strict";
import test from "node:test";
import { decideCallCompact, type CallCompactState } from "./callPillNavCompaction";

const open: CallCompactState = { compact: false, labelledWidth: null };

test("no pill: the menu keeps its labels", () => {
  assert.deepEqual(decideCallCompact(open, { hasPill: false, scrollWidth: 2000, clientWidth: 1200 }), open);
  assert.deepEqual(decideCallCompact({ compact: true, labelledWidth: 1500 }, { hasPill: false, scrollWidth: 900, clientWidth: 1200 }), open);
});

test("menu plus pill fit: labels stay", () => {
  assert.deepEqual(decideCallCompact(open, { hasPill: true, scrollWidth: 1200, clientWidth: 1200 }), open);
});

test("they don't fit: icons first, remembering the labelled width", () => {
  assert.deepEqual(decideCallCompact(open, { hasPill: true, scrollWidth: 1460, clientWidth: 1200 }), { compact: true, labelledWidth: 1460 });
});

test("compact stays compact until the bar is as wide as the labelled row needed", () => {
  const compact = { compact: true, labelledWidth: 1460 };
  // Icons now fit easily, but labels still would not: no flip back.
  assert.deepEqual(decideCallCompact(compact, { hasPill: true, scrollWidth: 1000, clientWidth: 1300 }), compact);
  assert.deepEqual(decideCallCompact(compact, { hasPill: true, scrollWidth: 1000, clientWidth: 1460 }), open);
});
