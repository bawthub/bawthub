import { strict as assert } from "node:assert";
import { test } from "node:test";
import { resolveRecentHistory } from "./rebaseRecentTail";
import type { Message } from "../useChatStore";

const msg = (id: string, timestamp: number): Message => ({ id, role: "user", content: id, timestamp });

test("long-gap refresh removes stale recent rows but retains loaded older pages", () => {
  const result = resolveRecentHistory({
    existing: [msg("older", 10), msg("known", 20), msg("stale", 30)],
    tail: [msg("known", 20), msg("answer", 40)],
    authoritativeTail: true, showLoading: false,
    scopeMatches: true, hasMore: true, oldest: 20, previousHasMore: false, previousOldest: 10,
  });
  assert.deepEqual(result.messages.map(m => m.id), ["older", "known", "answer"]);
  assert.equal(result.hasMore, false);
  assert.equal(result.oldest, 10);
});

test("long-gap refresh never preserves older rows from a different thread", () => {
  const result = resolveRecentHistory({
    existing: [msg("other-thread", 10)], tail: [msg("current-thread", 20)],
    authoritativeTail: true, showLoading: false,
    scopeMatches: false, hasMore: true, oldest: 20, previousHasMore: false, previousOldest: 10,
  });
  assert.deepEqual(result.messages.map(m => m.id), ["current-thread"]);
  assert.equal(result.hasMore, true);
  assert.equal(result.oldest, 20);
});

test("ordinary background sync still merges local rows", () => {
  const result = resolveRecentHistory({
    existing: [msg("local", 10)], tail: [msg("db", 20)],
    authoritativeTail: false, showLoading: false,
    scopeMatches: true, hasMore: true, oldest: 20, previousHasMore: true, previousOldest: 10,
  });
  assert.deepEqual(result.messages.map(m => m.id), ["local", "db"]);
});

test("TASK-1822: long-gap rebase keeps a queued send the server hasn't persisted", () => {
  const pending = new Set<string | undefined>(["queued"]);
  const result = resolveRecentHistory({
    existing: [msg("older", 10), msg("stale", 30), msg("queued", 50)],
    tail: [msg("new", 20), msg("answer", 40)],
    authoritativeTail: true, showLoading: false,
    scopeMatches: true, hasMore: true, oldest: 20, previousHasMore: false, previousOldest: 10,
    isPendingLocal: (m) => pending.has(m.id),
  });
  assert.deepEqual(result.messages.map(m => m.id), ["older", "new", "answer", "queued"]);
});

test("TASK-1822: a full reload keeps the queued send but not other stale rows", () => {
  const result = resolveRecentHistory({
    existing: [msg("stale", 30), msg("queued", 50)], tail: [msg("db", 20)],
    authoritativeTail: false, showLoading: true,
    scopeMatches: true, hasMore: false, oldest: 20, previousHasMore: false, previousOldest: null,
    isPendingLocal: (m) => m.id === "queued",
  });
  assert.deepEqual(result.messages.map(m => m.id), ["db", "queued"]);
});

test("TASK-1822: a pending row from another thread is not carried over", () => {
  const result = resolveRecentHistory({
    existing: [msg("queued", 50)], tail: [msg("db", 20)],
    authoritativeTail: true, showLoading: false,
    scopeMatches: false, hasMore: true, oldest: 20, previousHasMore: false, previousOldest: null,
    isPendingLocal: () => true,
  });
  assert.deepEqual(result.messages.map(m => m.id), ["db"]);
});

test("TASK-4870: a row that came while history was being read stays, in any load", () => {
  for (const [authoritativeTail, showLoading, scopeMatches] of [[true, false, true], [true, false, false], [false, true, false]]) {
    const result = resolveRecentHistory({
      existing: [msg("stale", 30), msg("db", 20), msg("late", 50)], tail: [msg("db", 20)],
      authoritativeTail, showLoading, scopeMatches,
      hasMore: false, oldest: 20, previousHasMore: false, previousOldest: null,
      arrived: (m) => m.id === "late",
    });
    assert.deepEqual(result.messages.map(m => m.id), ["db", "late"]);
  }
});

test("background sync that adds nothing keeps the existing array (TASK-3013)", () => {
  const existing = [msg("a", 10), msg("b", 20)];
  const base = { authoritativeTail: false, showLoading: false, scopeMatches: true, hasMore: false, oldest: null, previousHasMore: false, previousOldest: null };
  assert.equal(resolveRecentHistory({ ...base, existing, tail: [msg("a", 10), msg("b", 20)] }).messages, existing);
  const grown = resolveRecentHistory({ ...base, existing, tail: [msg("b", 20), msg("c", 30)] }).messages;
  assert.notEqual(grown, existing);
  assert.deepEqual(grown.map(m => m.id), ["a", "b", "c"]);
});

test("a background sync keeps the scroll-up position of the older pages it keeps", () => {
  const sync = (scopeMatches: boolean) => resolveRecentHistory({
    existing: [msg("older", 10), msg("known", 20)], tail: [msg("known", 20), msg("new", 30)],
    authoritativeTail: false, showLoading: false,
    scopeMatches, hasMore: true, oldest: 20, previousHasMore: false, previousOldest: 10,
  });
  assert.deepEqual([sync(true).hasMore, sync(true).oldest], [false, 10]);
  assert.deepEqual([sync(false).hasMore, sync(false).oldest], [true, 20]);
});

test("when more was missed than one page holds, scrolling up goes on from the new rows", () => {
  for (const authoritativeTail of [false, true]) {
    const result = resolveRecentHistory({
      existing: [msg("a", 10), msg("b", 20)], tail: [msg("y", 80), msg("z", 90)],
      authoritativeTail, showLoading: false,
      scopeMatches: true, hasMore: true, oldest: 80, previousHasMore: false, previousOldest: 10,
    });
    assert.deepEqual(result.messages.map(m => m.id), ["a", "b", "y", "z"]);
    assert.deepEqual([result.hasMore, result.oldest], [true, 80]);
  }
});
