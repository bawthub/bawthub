/** TASK-3047: the menu drops to icons before the call pill would cover it, and doesn't flip back and forth. */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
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

test("compact CSS hides only the labels, keeping them for screen readers; the state never shortens", () => {
  const css = readFileSync(fileURLToPath(new URL("./CallFollowerCard.css", import.meta.url)), "utf8");
  const rule = css.match(/\.app-primary-nav\[data-call-compact\] \[data-nav-label\] \{([^}]*)\}/)![1];
  assert.match(rule, /clip: rect\(0, 0, 0, 0\)/);
  assert.doesNotMatch(rule, /display:\s*none/);
  const state = css.match(/\.call-bar-state \{([^}]*)\}/)![1];
  assert.match(state, /flex:\s*none/);
  assert.doesNotMatch(state, /text-overflow/);
  const nav = readFileSync(fileURLToPath(new URL("../AppMainNav.tsx", import.meta.url)), "utf8");
  assert.match(nav, /attachCallPillCompaction\(node\)/);
  assert.equal((nav.match(/data-nav-label=/g) ?? []).length, 2);
});
