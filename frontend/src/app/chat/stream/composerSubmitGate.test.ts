import assert from "node:assert/strict";
import test from "node:test";

import {
  acquireComposerSubmit,
  isComposerSubmitPending,
  subscribeComposerSubmit,
} from "./composerSubmitGate";

test("a second acquire for the same bot is rejected until release", () => {
  const release = acquireComposerSubmit("gate-a");
  assert.ok(release);
  assert.equal(acquireComposerSubmit("gate-a"), null);
  assert.equal(isComposerSubmitPending("gate-a"), true);
  release();
  assert.equal(isComposerSubmitPending("gate-a"), false);
  const again = acquireComposerSubmit("gate-a");
  assert.ok(again);
  again();
});

test("locks are per bot", () => {
  const a = acquireComposerSubmit("gate-b1");
  const b = acquireComposerSubmit("gate-b2");
  assert.ok(a && b);
  a();
  b();
});

test("release is idempotent and does not free a newer holder", () => {
  const first = acquireComposerSubmit("gate-c");
  assert.ok(first);
  first();
  const second = acquireComposerSubmit("gate-c");
  assert.ok(second);
  first();
  assert.equal(isComposerSubmitPending("gate-c"), true);
  second();
  assert.equal(isComposerSubmitPending("gate-c"), false);
});

test("subscribers hear acquire and release", () => {
  let calls = 0;
  const stop = subscribeComposerSubmit(() => { calls += 1; });
  const release = acquireComposerSubmit("gate-d");
  release?.();
  stop();
  assert.equal(calls, 2);
});
