import assert from "node:assert/strict";
import test from "node:test";
import {
  BLOCKED_REASON_MAX, TASK_STATUSES, applyTaskStatusInvariants, clearArchiveOnReopen, clearBlockedReasonOnExit,
  clearFocusOnFinish, normalizeTaskStatus, resolveBlockedReason, resolveWaiting, WAITING_REASON_MAX,
} from "./taskStatusValidation";

test("task status normalization accepts only ASCII-case spellings of every enum", () => {
  for (const status of TASK_STATUSES) {
    for (const input of [status, status.toLowerCase(), status[0] + status.slice(1).toLowerCase()]) {
      assert.deepEqual(normalizeTaskStatus(input), { ok: true, value: status });
    }
  }
});

test("omitted differs from explicitly invalid task statuses", () => {
  assert.deepEqual(normalizeTaskStatus(undefined), { ok: true, value: undefined });
  for (const input of [null, "", " ", 0, false, [], {}, "RUNNING", "DONE", "TODO", "BACKLOG", "revıew", "QUEUED,REVIEW", " queued", "queued\n"]) {
    assert.deepEqual(normalizeTaskStatus(input, "task.status"), {
      ok: false, error: `task.status must be one of: ${TASK_STATUSES.join(", ")}`,
    });
  }
});

// ── BLOCKED (TASK-1368) ────────────────────────────────────────────────────

const REQUIRED = { ok: false, error: "blockedReason is required for BLOCKED: say what is needed to unblock it" };
const ONLY_BLOCKED = { ok: false, error: "blockedReason is only allowed when status is BLOCKED" };

test("BLOCKED is a task status", () => {
  assert.ok(TASK_STATUSES.includes("BLOCKED"));
  assert.deepEqual(normalizeTaskStatus("blocked"), { ok: true, value: "BLOCKED" });
});

test("entering BLOCKED requires a non-blank reason, stored trimmed", () => {
  for (const from of ["QUEUED", "IN_PROGRESS", "REVIEW", "BUG"]) {
    for (const raw of [undefined, null, "", "  \t", 3, {}, []]) {
      assert.deepEqual(resolveBlockedReason(from, "BLOCKED", raw), REQUIRED, `${from} ${JSON.stringify(raw)}`);
    }
    assert.deepEqual(resolveBlockedReason(from, "BLOCKED", "  Approve it \n"), { ok: true, blockedReason: "Approve it" });
  }
  assert.deepEqual(resolveBlockedReason("QUEUED", "BLOCKED", "x".repeat(BLOCKED_REASON_MAX)), { ok: true, blockedReason: "x".repeat(BLOCKED_REASON_MAX) });
  assert.deepEqual(resolveBlockedReason("QUEUED", "BLOCKED", "x".repeat(BLOCKED_REASON_MAX + 1)), {
    ok: false, error: `blockedReason must be at most ${BLOCKED_REASON_MAX} characters`,
  });
});

test("staying BLOCKED leaves the reason alone unless a new one is sent", () => {
  assert.deepEqual(resolveBlockedReason("BLOCKED", undefined, undefined), { ok: true, blockedReason: undefined });
  assert.deepEqual(resolveBlockedReason("BLOCKED", "BLOCKED", undefined), { ok: true, blockedReason: undefined });
  assert.deepEqual(resolveBlockedReason("BLOCKED", undefined, " new "), { ok: true, blockedReason: "new" });
  assert.deepEqual(resolveBlockedReason("BLOCKED", undefined, ""), REQUIRED);
  assert.deepEqual(resolveBlockedReason("BLOCKED", "BLOCKED", null), REQUIRED);
});

test("leaving BLOCKED clears the reason; other statuses reject one", () => {
  for (const to of TASK_STATUSES.filter((s) => s !== "BLOCKED")) {
    assert.deepEqual(resolveBlockedReason("BLOCKED", to, undefined), { ok: true, blockedReason: null }, to);
    assert.deepEqual(resolveBlockedReason("BLOCKED", to, null), { ok: true, blockedReason: null }, to);
    assert.deepEqual(resolveBlockedReason("BLOCKED", to, "why"), ONLY_BLOCKED, to);
    assert.deepEqual(resolveBlockedReason("QUEUED", to, undefined), { ok: true, blockedReason: undefined }, to);
    assert.deepEqual(resolveBlockedReason("QUEUED", to, "why"), ONLY_BLOCKED, to);
  }
  assert.deepEqual(resolveBlockedReason("IN_PROGRESS", undefined, "why"), ONLY_BLOCKED);
});

test("clearBlockedReasonOnExit nulls the reason on any write that sets a non-BLOCKED status", () => {
  assert.deepEqual(clearBlockedReasonOnExit({ status: "FAILED", response: "x" }), { status: "FAILED", response: "x", blockedReason: null });
  assert.deepEqual(clearBlockedReasonOnExit({ status: { set: "COMPLETED" } }), { status: { set: "COMPLETED" }, blockedReason: null });
  // A stray reason on an exit write is overridden: the invariant wins.
  assert.deepEqual(clearBlockedReasonOnExit({ status: "QUEUED", blockedReason: "stale" }), { status: "QUEUED", blockedReason: null });
  const blocked = { status: "BLOCKED", blockedReason: "why" };
  assert.equal(clearBlockedReasonOnExit(blocked), blocked);
  const untouched = { title: "x" };
  assert.equal(clearBlockedReasonOnExit(untouched), untouched);
  assert.deepEqual(clearBlockedReasonOnExit({ status: undefined, title: "x" }), { status: undefined, title: "x" });
  assert.equal(clearBlockedReasonOnExit(undefined), undefined);
});

// ── Focus (TASK-1380) ──────────────────────────────────────────────────────

test("clearFocusOnFinish nulls focus on exactly the finishing statuses", () => {
  for (const status of ["COMPLETED", "FAILED", "CANCELLED", "DELETED"]) {
    assert.deepEqual(clearFocusOnFinish({ status }), { status, focusRank: null, focusedAt: null });
    assert.deepEqual(clearFocusOnFinish({ status: { set: status } }), { status: { set: status }, focusRank: null, focusedAt: null });
  }
  // A focus write riding a finishing status loses: the invariant wins.
  assert.deepEqual(clearFocusOnFinish({ status: "FAILED", focusRank: 1 }), { status: "FAILED", focusRank: null, focusedAt: null });
  for (const status of TASK_STATUSES.filter((s) => !["COMPLETED", "FAILED", "CANCELLED", "DELETED"].includes(s))) {
    const data = { status, focusRank: 2 };
    assert.equal(clearFocusOnFinish(data), data, status);
  }
  const untouched = { title: "x" };
  assert.equal(clearFocusOnFinish(untouched), untouched);
  assert.equal(clearFocusOnFinish(undefined), undefined);
});

// ── Archive (TASK-1380) ────────────────────────────────────────────────────

test("clearArchiveOnReopen nulls archivedAt on every status that cannot be archived", () => {
  const archivedAt = new Date("2026-10-24T12:00:00Z");
  for (const status of ["COMPLETED", "FAILED", "CANCELLED"]) {
    const data = { status, archivedAt };
    assert.equal(clearArchiveOnReopen(data), data, status);
    assert.equal(clearArchiveOnReopen({ status: { set: status } }).status.set, status);
  }
  for (const status of TASK_STATUSES.filter((s) => !["COMPLETED", "FAILED", "CANCELLED"].includes(s))) {
    // Reopening (or deleting) unarchives, even when the write asks to archive.
    assert.deepEqual(clearArchiveOnReopen({ status, archivedAt }), { status, archivedAt: null }, status);
    assert.deepEqual(clearArchiveOnReopen({ status: { set: status } }), { status: { set: status }, archivedAt: null }, status);
  }
  const untouched = { archivedAt };
  assert.equal(clearArchiveOnReopen(untouched), untouched);
  assert.equal(clearArchiveOnReopen(undefined), undefined);
});

test("applyTaskStatusInvariants composes the BLOCKED, WAITING, focus and archive exits", () => {
  assert.deepEqual(applyTaskStatusInvariants({ status: "COMPLETED" }), {
    status: "COMPLETED", blockedReason: null, waitingOn: null, waitingReason: null, waitingSince: null, focusRank: null, focusedAt: null,
  });
  assert.deepEqual(applyTaskStatusInvariants({ status: "IN_PROGRESS" }), { status: "IN_PROGRESS", blockedReason: null, waitingOn: null, waitingReason: null, waitingSince: null, archivedAt: null });
  assert.deepEqual(applyTaskStatusInvariants({ status: "DELETED" }), {
    status: "DELETED", blockedReason: null, waitingOn: null, waitingReason: null, waitingSince: null, focusRank: null, focusedAt: null, archivedAt: null,
  });
  assert.deepEqual(applyTaskStatusInvariants({ status: "BLOCKED", blockedReason: "why" }), { status: "BLOCKED", blockedReason: "why", waitingOn: null, waitingReason: null, waitingSince: null, archivedAt: null });
  assert.deepEqual(applyTaskStatusInvariants({ status: "WAITING", waitingOn: "RESTART" }), { status: "WAITING", waitingOn: "RESTART", blockedReason: null, archivedAt: null });
  const untouched = { position: 3 };
  assert.equal(applyTaskStatusInvariants(untouched), untouched);
});

// ── TASK-2115 WAITING ──

test("entering WAITING needs a kind and a reason and stamps waitingSince", () => {
  const now = new Date("2026-11-06T22:30:00Z");
  assert.deepEqual(resolveWaiting("IN_PROGRESS", "WAITING", "restart", " bridge restart ", now),
    { ok: true, waitingOn: "RESTART", waitingReason: "bridge restart", waitingSince: now });
  assert.equal(resolveWaiting("IN_PROGRESS", "WAITING", undefined, "x").ok, false);
  assert.equal(resolveWaiting("IN_PROGRESS", "WAITING", "RESTART", undefined).ok, false);
});

test("WAITING fields are rejected outside WAITING and cleared on exit", () => {
  assert.deepEqual(resolveWaiting("IN_PROGRESS", "REVIEW", undefined, undefined),
    { ok: true, waitingOn: undefined, waitingReason: undefined, waitingSince: undefined });
  assert.equal(resolveWaiting("IN_PROGRESS", undefined, "RESTART", undefined).ok, false);
  assert.equal(resolveWaiting("QUEUED", "IN_PROGRESS", undefined, "x").ok, false);
  assert.deepEqual(resolveWaiting("WAITING", "IN_PROGRESS", undefined, undefined),
    { ok: true, waitingOn: null, waitingReason: null, waitingSince: null });
});

test("staying in WAITING validates only what it changes and keeps waitingSince", () => {
  assert.deepEqual(resolveWaiting("WAITING", undefined, undefined, undefined),
    { ok: true, waitingOn: undefined, waitingReason: undefined, waitingSince: undefined });
  assert.deepEqual(resolveWaiting("WAITING", "WAITING", "release", "  next prod release "),
    { ok: true, waitingOn: "RELEASE", waitingReason: "next prod release", waitingSince: undefined });
  assert.equal(resolveWaiting("WAITING", undefined, "soon", undefined).ok, false);
  assert.equal(resolveWaiting("WAITING", undefined, undefined, "  ").ok, false);
  assert.equal(resolveWaiting("WAITING", undefined, undefined, "x".repeat(WAITING_REASON_MAX + 1)).ok, false);
});
