import assert from "node:assert/strict";
import test from "node:test";
import { retroTotals, tokenTotal, type RetroTurn } from "./taskRetro";
import { botTimeline, pointTotal, timeSlots, usageByBot, usageTimeline } from "./usageTimeline";
import { dayStart } from "./viewerTimeZone";

const ZONE = "America/New_York";
const turn = (created_at: string, output_tokens: number | null) => ({ created_at, output_tokens, fresh_input_tokens: null,
  cache_read_tokens: null, cache_write_tokens: null, model_requests: null, cost_usd: null } as RetroTurn);

const WEEK = timeSlots("2026-10-30T04:00:00.000Z", "2026-11-06T05:00:00.000Z", ZONE);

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
  const { unit, points } = usageTimeline(turns, WEEK);
  assert.equal(unit, "day");
  assert.deepEqual(points.map(pointTotal), [1, 2, 4, 0, null, 0, 0]);
  assert.equal(points.reduce((sum, p) => sum + (pointTotal(p) ?? 0), 0),tokenTotal(retroTotals(turns)));
  assert.deepEqual(points.slice(2, 4).map((p) => p.start), ["2026-11-01T04:00:00.000Z", "2026-11-02T05:00:00.000Z"]);
});
test("a day is hours: 24, or 23 and 25 when the clocks change; the last 24 hours keep their exact ends", () => {
  const hours = (start: string, end: string) => usageTimeline([], timeSlots(start, end, ZONE));
  assert.deepEqual([hours("2026-12-29T05:00:00Z", "2026-12-30T05:00:00Z").unit, hours("2026-12-29T05:00:00Z", "2026-12-30T05:00:00Z").points.length], ["hour", 24]);
  assert.equal(hours("2026-03-08T05:00:00Z", "2026-03-09T04:00:00Z").points.length, 23);
  assert.equal(hours("2026-11-01T04:00:00Z", "2026-11-02T05:00:00Z").points.length, 25);
  const rolling = hours("2026-12-28T23:50:12.345Z", "2026-12-29T23:50:12.345Z").points;
  assert.deepEqual([rolling.length, rolling[0].start, rolling[23].end], [24, "2026-12-28T23:50:12.345Z", "2026-12-29T23:50:12.345Z"]);
});
test("each bot's own points and background work add up to all of it, kind by kind", () => {
  const by = (bot_id: string, at: string, tokens: number | null) => ({ ...turn(at, tokens), bot_id });
  const job = (bot_id: string | null, slot: number, output_tokens: number | null) => ({ path: null, earlier_key: false, model: "m", bot_id,
    calls: 1, unpriced: 0, cost_usd: null, fresh_input_tokens: 10, cache_read_tokens: null, cache_write_tokens: 4, output_tokens, uncounted: 0, slot });
  const moved = { ...by("robin", "2026-11-02T12:00:00Z", 4), earlier: turn("2026-11-02T12:00:00Z", 3) };
  const { usage, botTokens } = usageByBot([by("robin", "2026-10-30T12:00:00Z", 1), moved, by("wren", "2026-10-31T12:00:00Z", null)],
    [job("robin", 3, 5), job(null, 6, 90)], WEEK);
  const totals = (bot?: string) => (bot ? botTimeline(usage, botTokens[bot]) : usage).points.map(pointTotal);
  assert.deepEqual([totals("robin"), totals("wren"), totals("nobody"), totals()],
    [[1, 0, 0, 22, 0, 0, 0], [0, null, 0, 0, 0, 0, 0], [0, 0, 0, 0, 0, 0, 0], [1, null, 0, 22, 0, 0, 100]]);
  assert.deepEqual(botTokens.robin[3], { cache_read_tokens: null, cache_write_tokens: 4, fresh_input_tokens: 6, output_tokens: 12 });
  assert.equal(botTokens.robin[1], null);
});
