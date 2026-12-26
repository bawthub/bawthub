import assert from "node:assert/strict";
import test from "node:test";
import { sortByMostRecent } from "@/app/tools/sortByMostRecent";
import { formatDayTime, formatDurationWords, formatOverdueWords, timeAgo, toEpochMs, toEpochSeconds } from "./dates";

test("a time without a zone is UTC, however it is written", () => {
  const at = Date.UTC(2026, 0, 2, 3, 4, 5);
  for (const value of ["2026-01-02T03:04:05", "2026-01-02 03:04:05", " 2026-01-02T03:04:05.000 ", "2026-01-02T03:04:05Z", "2026-01-01T22:04:05-05:00", at, at / 1000, String(at / 1000), new Date(at)]) {
    assert.equal(toEpochMs(value), at, String(value));
    assert.equal(toEpochSeconds(value), at / 1000, String(value));
  }
});

test("epoch seconds keep every digit, so paging cursors still match", () => {
  assert.equal(toEpochSeconds(1766612345.123457), 1766612345.123457);
  assert.equal(toEpochSeconds("1766612345.123457"), 1766612345.123457);
});

test("missing and unreadable times are null", () => {
  for (const value of [null, undefined, "", "  ", "soon", Number.NaN, new Date("soon"), {}]) assert.equal(toEpochMs(value), null);
  assert.equal(timeAgo("soon"), "");
  assert.equal(timeAgo("2026-01-02T03:04:05", Date.UTC(2026, 0, 2, 3, 9, 5)), "5m ago");
});

test("timeAgo has a short form for tables and can give the date after a week", () => {
  const now = Date.UTC(2026, 7, 20, 12);
  const ago = (minutes: number, options?: Parameters<typeof timeAgo>[2]) => timeAgo(now - minutes * 60_000, now, options);
  const day = 24 * 60;
  const ages = [0, 5, 3 * 60, 6 * day, 29 * day, 30 * day, 95 * day];
  assert.deepEqual(ages.map((age) => ago(age)), ["just now", "5m ago", "3h ago", "6d ago", "29d ago", "30d ago", "95d ago"]);
  assert.deepEqual(ages.map((age) => ago(age, { short: true })), ["just now", "5m", "3h", "6d", "29d", "1mo", "3mo"]);
  assert.equal(ago(6 * day, { dateAfterWeek: true }), "6d ago");
  assert.equal(ago(7 * day, { dateAfterWeek: true }), new Date(now - 7 * day * 60_000).toLocaleDateString(undefined, { month: "short", day: "numeric" }));
});

test("records sort newest first and undated ones keep their order last", () => {
  const rows = [{ id: 1 }, { id: 2, created_at: "2026-01-02 03:04:05" }, { id: 3 }, { id: 4, timestamp: "2026-01-02T03:04:06Z" }];
  assert.deepEqual(sortByMostRecent(rows).map((row) => row.id), [4, 2, 1, 3]);
});

test("a clock time names the day once it isn't today, then the date", () => {
  const now = new Date(2026, 11, 25, 9, 41).getTime();
  const clock = (at: Date) => at.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
  const today = new Date(2026, 11, 25, 4, 33), yesterday = new Date(2026, 11, 24, 23, 10), older = new Date(2026, 11, 12, 23, 10);
  assert.equal(formatDayTime(today, now), clock(today));
  assert.equal(formatDayTime(yesterday, now), `${yesterday.toLocaleDateString(undefined, { weekday: "short" })} ${clock(yesterday)}`);
  assert.equal(formatDayTime(older, now), `${older.toLocaleDateString(undefined, { month: "short", day: "numeric" })} ${clock(older)}`);
  assert.equal(formatDayTime(null, now), "");
});

test("durations in words use one unit, and an overdue age never reads the same as its limit", () => {
  assert.deepEqual([1, 45, 119, 120, 3600, 7200, 21_600, 86_400, 121_909, 259_200].map(formatDurationWords),
    ["1 second", "45 seconds", "119 seconds", "2 minutes", "60 minutes", "2 hours", "6 hours", "24 hours", "34 hours", "3 days"]);
  assert.equal(formatOverdueWords(901, 900), "just over 15 minutes");
  assert.equal(formatOverdueWords(1200, 900), "20 minutes");
});
