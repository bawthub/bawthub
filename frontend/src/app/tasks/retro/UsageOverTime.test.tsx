import assert from "node:assert/strict";
import test from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import type { RetroTurn } from "@/lib/taskRetro";
import { usageTimeline } from "@/lib/usageTimeline";
import { UsageOverTime, axisLevels, pointNames, slotAt } from "./UsageOverTime";

const ZONE = "America/New_York";
process.env.TZ = ZONE;
const turn = (created_at: string, output_tokens: number | null) => ({ created_at, output_tokens, fresh_input_tokens: null,
  cache_read_tokens: null, cache_write_tokens: null, model_requests: null, cost_usd: null } as RetroTurn);
const week = (turns: RetroTurn[], now = "2026-12-24T23:00:00Z") =>
  usageTimeline(turns, "2026-12-21T05:00:00.000Z", "2026-12-28T05:00:00.000Z", ZONE, Date.parse(now));
const html = (timeline: ReturnType<typeof week>, all = false) =>
  renderToStaticMarkup(<UsageOverTime timeline={timeline} all={all} className="slab" />);

test("the axis has round steps, four at most, up to the tallest bar", () => {
  assert.deepEqual(axisLevels(2_914_729_327), [0, 1e9, 2e9, 3e9]);
  assert.deepEqual(axisLevels(188_000_000), [0, 5e7, 1e8, 1.5e8, 2e8]);
  assert.deepEqual(axisLevels(1), [0, 1]);
  for (let max = 1; max < 1e12; max = Math.ceil(max * 1.7)) {
    const levels = axisLevels(max);
    assert.ok(levels.at(-1)! >= max && levels.length <= 5, String(max));
  }
});
test("it opens on the peak, lists only time that has passed, and marks the day still running", () => {
  const page = html(week([turn("2026-12-22T15:00:00Z", 1234), turn("2026-12-23T15:00:00Z", null), turn("2026-12-24T15:00:00Z", 500)]));
  assert.match(page, /Tokens by day/);
  assert.match(page, /aria-valuemax="4" aria-valuenow="2" aria-valuetext="Peak · Tue, Dec 22, 1,234 tokens"/);
  const rows = [...page.matchAll(/<td>(.*?)<\/td><td>(.*?)<\/td>/g)].map((m) => [m[1], m[2]]);
  assert.deepEqual(rows, [["Mon, Dec 21", "0"], ["Tue, Dec 22", "1,234"], ["Wed, Dec 23", "Not reported"], ["Thu, Dec 24 to 6 PM", "500"]]);
  assert.match(page, /Today to 6 PM/);
  assert.equal(page.match(/data-partial/g)?.length, 1);
  assert.match(page, /Day · EST/);
});
test("a range without tokens says so, and a page of all usage says these are task tokens", () => {
  const empty = html(week([turn("2026-12-22T15:00:00Z", null)]), true);
  assert.match(empty, /Task tokens by day/);
  assert.match(empty, /No tokens recorded/);
  assert.doesNotMatch(empty, /slider|table/);
});
test("pointing at hours still to come reads nothing, and dragging back reads again", () => {
  // Today at 6:12 PM: 19 of 24 hours have started.
  const drag = [2.5, 23.5, 19.1, 18.9, -3].map((hour) => slotAt(hour / 24, 24, 19));
  assert.deepEqual(drag, [2, null, null, 18, 0]);
  // A finished range holds its last point when a drag runs off the edge.
  assert.equal(slotAt(1.2, 7, 7), 6);
  assert.equal(slotAt(1.2, 7, 4), null);
});
test("hours read exactly, and name their zone on a day the clocks change", () => {
  const day = (start: string, end: string) => usageTimeline([], start, end, ZONE, Date.parse(end));
  const rolling = day("2026-12-28T23:50:00.000Z", "2026-12-29T23:50:00.000Z");
  assert.equal(pointNames(rolling, ZONE).full(rolling.points[0]), "Dec 28, 6:50 PM–7:50 PM");
  assert.equal(pointNames(rolling, ZONE).tick(rolling.points[3], 3), "9:50pm");
  const fall = day("2026-11-01T04:00:00.000Z", "2026-11-02T05:00:00.000Z");
  assert.deepEqual([1, 2].map((i) => pointNames(fall, ZONE).full(fall.points[i])),
    ["Nov 1, 1 AM EDT–1 AM EST", "Nov 1, 1 AM EST–2 AM EST"]);
});
