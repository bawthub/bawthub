import assert from "node:assert/strict";
import { test } from "node:test";
import { continuityDayLabel, continuityTimeLabel, groupContinuityDays } from "./sessionContinuityTime";
import { groupContinuitySources } from "./sessionDetailsPresentation";
import type { ContinuitySource } from "./sessionDetailsApi";

const zone = "America/New_York";
const seconds = (iso: string) => Date.parse(iso) / 1000;
const now = Date.parse("2026-10-17T16:00:00-04:00");
const source = (index: number, timestamp?: number): ContinuitySource => ({ index, id: String(index), timestamp, available: true, shortened: false, role: "user", content: "/new" });

test("local day boundaries preserve selection order, including repeated dates and unknown sources", () => {
  const yesterday = seconds("2026-10-16T23:59:00-04:00");
  const today = seconds("2026-10-17T00:01:00-04:00");
  const messages = [source(0, yesterday), source(1, yesterday), source(2, today), { ...source(3), available: false }, source(4, yesterday)];
  const before = structuredClone(messages);
  const days = groupContinuityDays(messages, zone);
  assert.deepEqual(days.map(d => d.key), ["2026-10-16", "2026-10-17", "unknown", "2026-10-16"]);
  assert.deepEqual(days.flatMap(d => d.messages), before);
  assert.deepEqual(messages, before);
  assert.deepEqual(days.map(d => groupContinuitySources(d.messages)[0].messages.length), [2, 1, 1, 1]);
  assert.deepEqual(groupContinuityDays([], zone), []);
});

test("day labels include weekday/date plus calendar-relative time", () => {
  assert.equal(continuityDayLabel(seconds("2026-10-17T01:00:00-04:00"), now, zone).relative, "Today");
  const yesterday = continuityDayLabel(seconds("2026-10-16T23:59:00-04:00"), now, zone);
  assert.equal(yesterday.relative, "Yesterday");
  assert.match(yesterday.exact, /Friday/);
  assert.match(yesterday.exact, /2026/);
  assert.equal(continuityDayLabel(seconds("2026-10-14T12:00:00-04:00"), now, zone).relative, "3 days ago");
  assert.equal(continuityDayLabel(seconds("2026-10-18T12:00:00-04:00"), now, zone).relative, "tomorrow");
});

test("yesterday is a calendar day across both daylight-saving transitions", () => {
  for (const [earlier, later] of [
    ["2026-03-08T00:30:00-05:00", "2026-03-09T00:15:00-04:00"],
    ["2026-11-01T00:30:00-04:00", "2026-11-02T00:15:00-05:00"],
  ]) assert.equal(continuityDayLabel(seconds(earlier), Date.parse(later), zone).relative, "Yesterday");
});

test("message timestamps retain exact clock, accessible date, and honest relative age", () => {
  const label = continuityTimeLabel(seconds("2026-10-17T14:00:00-04:00"), now, zone)!;
  assert.equal(label.clock, "2:00 PM");
  assert.equal(label.relative, "2 hours ago");
  assert.match(label.exact, /Saturday/);
  assert.equal(label.iso, "2026-10-17T18:00:00.000Z");
  assert.equal(continuityTimeLabel(now / 1000 - 90, now, zone)?.relative, "1 minute ago");
  assert.equal(continuityTimeLabel(now / 1000 - 30, now, zone)?.relative, "just now");
  assert.equal(continuityTimeLabel(now / 1000 + 3600, now, zone)?.relative, "in 1 hour");
});

test("missing/invalid dates stay unknown while epoch zero remains valid", () => {
  for (const invalid of [undefined, NaN, Infinity, 1e20]) {
    assert.equal(continuityTimeLabel(invalid, now, zone), null);
    assert.equal(continuityDayLabel(invalid, now, zone).relative, "Date not recorded");
    assert.equal(groupContinuityDays([source(0, invalid)], zone)[0].key, "unknown");
  }
  assert.equal(continuityTimeLabel(0, now, zone)?.iso, "1970-01-01T00:00:00.000Z");
});
