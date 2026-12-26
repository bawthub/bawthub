import { test } from "node:test";
import assert from "node:assert/strict";
import { formatResultTime, relativeLabel, toResultDate } from "./formatResultTime";

const NOW = new Date(2026, 9, 24, 12, 27, 30).getTime(); // local Oct 24 2026, 12:27:30

test("normalises epoch seconds, epoch ms and ISO strings to the same instant", () => {
  const ms = new Date(2026, 9, 24, 12, 19).getTime();
  assert.equal(toResultDate(ms / 1000)?.getTime(), ms);
  assert.equal(toResultDate(ms)?.getTime(), ms);
  assert.equal(toResultDate(new Date(ms).toISOString())?.getTime(), ms);
  assert.equal(toResultDate("not a date"), null);
  assert.equal(toResultDate(undefined), null);
  assert.equal(toResultDate(""), null);
});

test("formats date · time · relative in the given locale, omitting the current year", () => {
  const time = formatResultTime(new Date(2026, 9, 24, 12, 19).getTime() / 1000, NOW, "en-US");
  assert.equal(time?.label, "Oct 24 · 12:19 PM · 8m ago");
});

test("adds the year when the timestamp is from another year", () => {
  const time = formatResultTime(new Date(2025, 2, 3, 9, 5).toISOString(), NOW, "en-US");
  assert.match(time!.label, /^Mar 3, 2025 · 9:05 AM · 1y ago$/);
});

test("keeps the full ISO in dateTime and title", () => {
  const instant = new Date(2026, 9, 24, 12, 19);
  const time = formatResultTime(instant.toISOString(), NOW, "en-US")!;
  assert.equal(time.iso, instant.toISOString());
  assert.ok(time.title.includes(instant.toISOString()));
  assert.ok(time.title.includes("2026"));
});

test("relative part picks the largest whole unit", () => {
  const ago = (seconds: number) => relativeLabel(new Date(NOW - seconds * 1000), NOW, "en-US");
  assert.equal(ago(20), "now");
  assert.equal(ago(59 * 60), "59m ago");
  assert.equal(ago(3 * 3600), "3h ago");
  assert.equal(ago(86_400), "1d ago");
  assert.equal(ago(14 * 86_400), "2w ago");
  assert.equal(ago(150 * 86_400), "5mo ago");
  assert.equal(ago(-20), "now");
});

test("returns null for unusable timestamps", () => {
  assert.equal(formatResultTime(null, NOW), null);
  assert.equal(formatResultTime("garbage", NOW), null);
});
