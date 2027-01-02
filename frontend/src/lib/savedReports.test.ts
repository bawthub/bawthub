import assert from "node:assert/strict";
import { test } from "node:test";
import { costLabel, noReplyLine, outcomeBadge, parseReportSaved, weekTotal, withReport, type ReportUsage, type SavedReport } from "./savedReports";

const usage = (extra: Partial<ReportUsage> = {}): ReportUsage => ({
  model: "big", seconds: 9, tokens_in: 1000, tokens_out: 100, cached_in: 0, billing: "billed", cost_usd: 0.25, paid_searches: {}, ...extra,
});
const report = (id: string, extra: Partial<SavedReport> = {}): SavedReport => ({
  id, bot_id: "ada", bot_name: "Ada", topic: "space", label: "Space", status: "written", at: "2026-12-24T12:00:00Z", day: "2026-12-24",
  timezone: "UTC", turn_id: "t", message_id: "m", opened: true, stories: [], sources: [], missing: [], reply: "Text", error: null, usage: usage(), ...extra,
});

test("only a recorded charge is shown as money", () => {
  assert.equal(costLabel(usage()), "$0.25");
  assert.equal(costLabel(usage({ billing: "subscription", cost_usd: null })), "Subscription");
  assert.equal(costLabel(usage({ billing: "local", cost_usd: null })), "Local model");
  assert.equal(costLabel(usage({ billing: "billed", cost_usd: null })), "Not recorded");
  assert.equal(costLabel(null), "Not recorded");
});

test("the week adds up what was recorded and says what it leaves out", () => {
  assert.deepEqual(weekTotal([report("a"), report("b", { usage: usage({ cost_usd: 0.5 }) })]),
    { cost: "$0.75", tokens: "2.0k in, 200 out", note: null });
  const mixed = weekTotal([
    report("a", { usage: usage({ paid_searches: { Brave: 2 } }) }),
    report("b", { usage: usage({ billing: "subscription", cost_usd: null }) }),
    report("c", { usage: usage({ billing: "local", cost_usd: null }) }),
    report("d", { usage: null }),
  ]);
  assert.equal(mixed.cost, "$0.25");
  assert.equal(mixed.note, "Not in the cost: 1 on a subscription, 1 on a local model, 1 with no cost recorded; the price of 2 paid searches.");
  assert.equal(weekTotal([report("d", { usage: null })]).cost, "None recorded");
});

test("a saved report replaces its earlier version, newest first", () => {
  const list = [report("b", { at: "2026-12-24T12:00:00Z", opened: false }), report("a", { at: "2026-12-23T12:00:00Z" })];
  assert.deepEqual(withReport(list, { ...list[0]!, opened: true }).map((row) => [row.id, row.opened]), [["b", true], ["a", true]]);
  assert.deepEqual(withReport(list, report("c", { at: "2026-12-25T12:00:00Z" })).map((row) => row.id), ["c", "b", "a"]);
});

test("only a whole topic_report_saved frame counts", () => {
  const frame = { _type: "topic_report_saved", user_id: "sam", report: report("a") };
  assert.deepEqual(parseReportSaved(frame), { user_id: "sam", report: frame.report });
  assert.equal(parseReportSaved({ ...frame, _type: "topic_report" }), null);
  assert.equal(parseReportSaved({ ...frame, report: null }), null);
});

test("a day without a report says what happened", () => {
  assert.equal(outcomeBadge("written"), null);
  assert.equal(outcomeBadge("nothing_new")?.label, "Nothing new");
  assert.equal(noReplyLine(report("a", { status: "failed", reply: null })), "Ada couldn’t finish this report.");
  assert.equal(noReplyLine(report("a", { status: "nothing_new", reply: null })), "Nothing new was found.");
});
