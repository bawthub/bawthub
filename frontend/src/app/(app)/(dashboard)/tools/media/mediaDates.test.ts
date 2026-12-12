import assert from "node:assert/strict";
import test from "node:test";
import { dateOptions, dateRange, parseDay } from "./mediaDates";

const now = new Date(2026, 11, 12, 15, 30);
const local = (y: number, m: number, d: number) => new Date(y, m - 1, d).toISOString();

test("lists quick picks, the last 12 months and a custom range", () => {
  const values = dateOptions(now).map((option) => option.value);
  assert.deepEqual(values.slice(0, 4), ["all", "7d", "30d", "m:2026-12"]);
  assert.ok(values.includes("m:2026-01"));
  assert.ok(!values.includes("m:2025-12"));
  assert.equal(values.at(-1), "custom");
});

test("quick picks start at local midnight so the range is stable all day", () => {
  assert.deepEqual(dateRange("all", "", "", now), {});
  assert.deepEqual(dateRange("7d", "", "", now), { since: local(2026, 12, 6) });
  assert.deepEqual(dateRange("30d", "", "", now), { since: local(2026, 11, 13) });
});

test("a month runs to the next month's first day", () => {
  assert.deepEqual(dateRange("m:2026-11", "", "", now), { since: local(2026, 11, 1), until: local(2026, 12, 1) });
  assert.deepEqual(dateRange("m:2026-12", "", "", now), { since: local(2026, 12, 1), until: local(2027, 1, 1) });
});

test("custom range includes the whole 'to' day, allows open ends and swaps a reversed range", () => {
  assert.deepEqual(dateRange("custom", "2026-11-01", "2026-11-15", now), { since: local(2026, 11, 1), until: local(2026, 11, 16) });
  assert.deepEqual(dateRange("custom", "", "2026-11-15", now), { until: local(2026, 11, 16) });
  assert.deepEqual(dateRange("custom", "2026-11-01", "", now), { since: local(2026, 11, 1) });
  assert.deepEqual(dateRange("custom", "2026-11-15", "2026-11-01", now), { since: local(2026, 11, 1), until: local(2026, 11, 16) });
  assert.deepEqual(dateRange("custom", "", "", now), {});
});

test("invalid day input is ignored", () => {
  assert.equal(parseDay("2026-02-30"), null);
  assert.equal(parseDay("nope"), null);
  assert.deepEqual(dateRange("custom", "2026-13-01", "", now), {});
});
