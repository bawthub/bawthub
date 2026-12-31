import assert from "node:assert/strict";
import test from "node:test";
import { retroTotals, tokenTotal, type RetroTurn } from "./taskRetro";
import { usageTimeline } from "./usageTimeline";
import { dayStart } from "./viewerTimeZone";

const ZONE = "America/New_York";
const turn = (created_at: string, output_tokens: number | null) => ({ created_at, output_tokens, fresh_input_tokens: null,
  cache_read_tokens: null, cache_write_tokens: null, model_requests: null, cost_usd: null } as RetroTurn);

test("a day starts at local midnight, or at 1 AM where the clocks skip it", () => {
  const at = (day: string, zone: string) => new Date(dayStart(day, zone)).toISOString();
  assert.equal(at("2026-12-29", "UTC"), "2026-12-29T00:00:00.000Z");
  assert.equal(at("2026-12-29", ZONE), "2026-12-29T05:00:00.000Z");
  assert.equal(at("2026-12-29", "Pacific/Kiritimati"), "2026-12-28T10:00:00.000Z");
  assert.equal(at("2026-12-29", "Pacific/Pago_Pago"), "2026-12-29T11:00:00.000Z");
  assert.equal(at("2018-11-04", "America/Sao_Paulo"), "2018-11-04T03:00:00.000Z");
});
test("a week is seven local days that add up to the page's total", () => {
  const turns = [turn("2026-10-31T03:59:59Z", 1), turn("2026-10-31T04:00:00Z", 2), turn("2026-11-02T04:30:00Z", 4), turn("2026-11-03T12:00:00Z", null)];
  const { unit, points } = usageTimeline(turns, "2026-10-30T04:00:00.000Z", "2026-11-06T05:00:00.000Z", ZONE);
  assert.equal(unit, "day");
  assert.deepEqual(points.map((p) => p.tokens), [1, 2, 4, 0, null, 0, 0]);
  assert.equal(points.reduce((sum, p) => sum + (p.tokens ?? 0), 0), tokenTotal(retroTotals(turns)));
  assert.deepEqual(points.slice(2, 4).map((p) => p.start), ["2026-11-01T04:00:00.000Z", "2026-11-02T05:00:00.000Z"]);
});
test("a day is hours: 24, or 23 and 25 when the clocks change; the last 24 hours keep their exact ends", () => {
  const hours = (start: string, end: string) => usageTimeline([], start, end, ZONE);
  assert.deepEqual([hours("2026-12-29T05:00:00Z", "2026-12-30T05:00:00Z").unit, hours("2026-12-29T05:00:00Z", "2026-12-30T05:00:00Z").points.length], ["hour", 24]);
  assert.equal(hours("2026-03-08T05:00:00Z", "2026-03-09T04:00:00Z").points.length, 23);
  assert.equal(hours("2026-11-01T04:00:00Z", "2026-11-02T05:00:00Z").points.length, 25);
  const rolling = hours("2026-12-28T23:50:12.345Z", "2026-12-29T23:50:12.345Z").points;
  assert.deepEqual([rolling.length, rolling[0].start, rolling[23].end], [24, "2026-12-28T23:50:12.345Z", "2026-12-29T23:50:12.345Z"]);
});
