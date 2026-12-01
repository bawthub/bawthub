/**
 * TASK-705 al fix F1 regression tests.
 *
 * The two acceptance behaviors al's fix required, enshrined:
 *   (a) snapshot under TASK-A, binding CLEARED before complete → link fires
 *       with TASK-A. (Round 1 bug: taskRef=null at fire time → mutationFn
 *       threw → onError swallowed → the link that was PROMISED silently
 *       never landed.)
 *   (b) snapshot under TASK-A, binding SWITCHED to TASK-B before complete →
 *       link fires with TASK-A, never B. (Round 1 bug: hook read live URL
 *       taskRef → wrote CHAT-source link to TASK-B → data corruption from
 *       the user's POV, invisible because auto-link failures/successes are silent.)
 *
 * dispatchAutoLinkForCompletedTurn NEVER reads any URL/binding state directly,
 * only its arguments — the tests below therefore never model "live binding"
 * as an input. That's the point of the extraction: the function CANNOT read
 * the binding, so it CANNOT get it wrong. Any regression that reintroduces
 * an ambient read would fail one of these tests at the mutate boundary.
 */
import assert from "node:assert/strict";
import test from "node:test";
import {
  dispatchAutoLinkForCompletedTurn,
  type AutoLinkVars,
  type PendingLink,
} from "./dispatchAutoLink";

const SESSION_A = "00000000-0000-4000-8000-000000000001";
const SESSION_B = "00000000-0000-4000-8000-000000000002";
const TRIGGER = "00000000-0000-4000-8000-00000000ff01";
const TURN_ID = "turn-0123456789abcdef0123456789abcdef";

function makePending(overrides: Partial<PendingLink> = {}): PendingLink {
  return {
    taskRef: "TASK-A",
    sessionId: SESSION_A,
    botId: "loopy",
    triggerMessageId: TRIGGER,
    ...overrides,
  };
}

function record() {
  const calls: AutoLinkVars[] = [];
  return { calls, mutate: (vars: AutoLinkVars) => { calls.push(vars); } };
}

// ── Al's mandatory regressions ─────────────────────────────────────

test("F1a: link fires with pending.taskRef even when the LIVE URL binding is cleared", () => {
  const pending = new Map<string, PendingLink>();
  pending.set(TRIGGER, makePending({ taskRef: "TASK-A" }));
  const rec = record();
  // "URL binding cleared" would surface here as… nothing at all. The pure fn
  // has no argument to read the URL binding from — the fix is that the write
  // path is structurally incapable of reading it. Success = the vars carry
  // TASK-A from the snapshot.
  const fired = dispatchAutoLinkForCompletedTurn({
    event: { bot_id: "loopy", turn_id: TURN_ID, status: "completed" },
    pending,
    resolveTriggerMessageId: () => TRIGGER,
    mutate: rec.mutate,
  });
  assert.equal(fired, true);
  assert.equal(rec.calls.length, 1);
  assert.equal(rec.calls[0].taskRef, "TASK-A");
});

test("F1b: link fires with pending.taskRef even after the URL binding switches to TASK-B", () => {
  // Two pending snapshots dispatched in quick succession under TASK-A. Then
  // the URL binding switches to TASK-B before either turn_complete arrives.
  // Both must still link to TASK-A (their SEND-time binding), never TASK-B.
  const pending = new Map<string, PendingLink>();
  const TRIGGER_TWO = "00000000-0000-4000-8000-00000000ff02";
  pending.set(TRIGGER, makePending({ taskRef: "TASK-A", triggerMessageId: TRIGGER }));
  pending.set(TRIGGER_TWO, makePending({ taskRef: "TASK-A", triggerMessageId: TRIGGER_TWO }));
  const rec = record();
  // Fire both. Neither vars object may carry TASK-B — the fixed code path
  // has no way to reach it.
  dispatchAutoLinkForCompletedTurn({
    event: { bot_id: "loopy", turn_id: TURN_ID, status: "completed" },
    pending,
    resolveTriggerMessageId: () => TRIGGER,
    mutate: rec.mutate,
  });
  dispatchAutoLinkForCompletedTurn({
    event: { bot_id: "loopy", turn_id: "turn-11112222333344445555666677778888", status: "completed" },
    pending,
    resolveTriggerMessageId: () => TRIGGER_TWO,
    mutate: rec.mutate,
  });
  assert.equal(rec.calls.length, 2);
  for (const c of rec.calls) {
    assert.equal(c.taskRef, "TASK-A", "no vars object may carry the post-switch TASK-B");
    assert.notEqual(c.taskRef, "TASK-B");
  }
  // Both pending entries consumed — no leak into a later fire.
  assert.equal(pending.size, 0);
});

// ── Supporting invariants ──────────────────────────────────────────

test("removes the pending entry after dispatch so a duplicate event does not double-fire", () => {
  const pending = new Map<string, PendingLink>();
  pending.set(TRIGGER, makePending());
  const rec = record();
  const first = dispatchAutoLinkForCompletedTurn({
    event: { bot_id: "loopy", turn_id: TURN_ID, status: "completed" },
    pending,
    resolveTriggerMessageId: () => TRIGGER,
    mutate: rec.mutate,
  });
  const second = dispatchAutoLinkForCompletedTurn({
    event: { bot_id: "loopy", turn_id: TURN_ID, status: "completed" },
    pending,
    resolveTriggerMessageId: () => TRIGGER,
    mutate: rec.mutate,
  });
  assert.equal(first, true);
  assert.equal(second, false);
  assert.equal(rec.calls.length, 1);
});

test("no-op when the event's status is not 'completed'", () => {
  const pending = new Map<string, PendingLink>();
  pending.set(TRIGGER, makePending());
  const rec = record();
  for (const status of ["cancelled", "timeout", "error", null, undefined]) {
    const fired = dispatchAutoLinkForCompletedTurn({
      event: { bot_id: "loopy", turn_id: TURN_ID, status: status as string | null },
      pending,
      resolveTriggerMessageId: () => TRIGGER,
      mutate: rec.mutate,
    });
    assert.equal(fired, false);
  }
  assert.equal(rec.calls.length, 0);
  // Pending untouched — a later completed event for the same turn can still
  // fire once ownership resolves.
  assert.equal(pending.size, 1);
});

test("no-op when turn_id does not map to any pending trigger", () => {
  const pending = new Map<string, PendingLink>();
  pending.set(TRIGGER, makePending());
  const rec = record();
  const fired = dispatchAutoLinkForCompletedTurn({
    event: { bot_id: "loopy", turn_id: TURN_ID, status: "completed" },
    pending,
    resolveTriggerMessageId: () => null,
    mutate: rec.mutate,
  });
  assert.equal(fired, false);
  assert.equal(rec.calls.length, 0);
  assert.equal(pending.size, 1, "unrelated pending entries stay alive");
});

test("uses TASK-709 event.session_id when canonical UUID; falls back to snapshot otherwise", () => {
  const pending = new Map<string, PendingLink>();
  pending.set(TRIGGER, makePending({ sessionId: SESSION_A }));
  const rec = record();
  dispatchAutoLinkForCompletedTurn({
    event: {
      bot_id: "loopy",
      turn_id: TURN_ID,
      status: "completed",
      session_id: SESSION_B,
    },
    pending,
    resolveTriggerMessageId: () => TRIGGER,
    mutate: rec.mutate,
  });
  assert.equal(rec.calls[0].sessionId, SESSION_B, "server session wins when durable");

  const pending2 = new Map<string, PendingLink>();
  pending2.set(TRIGGER, makePending({ sessionId: SESSION_A }));
  const rec2 = record();
  dispatchAutoLinkForCompletedTurn({
    event: {
      bot_id: "loopy",
      turn_id: TURN_ID,
      status: "completed",
      session_id: "not-a-uuid",
    },
    pending: pending2,
    resolveTriggerMessageId: () => TRIGGER,
    mutate: rec2.mutate,
  });
  assert.equal(rec2.calls[0].sessionId, SESSION_A, "snapshot session on garbage event.session_id");
});

test("source is always 'CHAT' — auto-link is the bound-mode contract, MANUAL is the button", () => {
  const pending = new Map<string, PendingLink>();
  pending.set(TRIGGER, makePending());
  const rec = record();
  dispatchAutoLinkForCompletedTurn({
    event: { bot_id: "loopy", turn_id: TURN_ID, status: "completed" },
    pending,
    resolveTriggerMessageId: () => TRIGGER,
    mutate: rec.mutate,
  });
  assert.equal(rec.calls[0].source, "CHAT");
});
