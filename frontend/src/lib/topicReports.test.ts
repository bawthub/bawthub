import assert from "node:assert/strict";
import { test } from "node:test";
import { helloLine } from "@/app/start/hello";
import {
  clockLabel, isFirstReportDue, missingLine, nextDailyLabel, reportHeading, reportLine, reportTimes, whenLabel, zoneLabel,
  type ReportStatus, type ReportWatch, type TopicReport,
} from "./topicReports";

const ZONE = "America/New_York";
/** 9:00 AM Eastern on Thursday, December 24. */
const NOW = new Date("2026-12-24T14:00:00Z");

const report = (status: ReportStatus, extra: Partial<TopicReport> = {}): TopicReport => ({
  id: "r1", topic: "space", label: "Space", noun: "space", status, slot: NOW.toISOString(), updated_at: NOW.toISOString(),
  items: [], source_count: 4, missing: [], message_id: null, opened: false, ...extra,
});
const watch = (extra: Partial<ReportWatch> = {}): ReportWatch => ({
  bot_id: "bot", topic: "space", label: "Space", noun: "space", state: "on", cadence: "daily", local_time: "07:00", timezone: ZONE,
  next_at: "2026-12-25T12:00:00Z", phone_declined: false, weekly_offered: false, first: true, report: null, previous: null, ...extra,
});

test("times read as a person says them, in the report's own zone", () => {
  assert.deepEqual(["00:00", "07:00", "12:00", "18:30"].map(clockLabel), ["12:00 AM", "7:00 AM", "12:00 PM", "6:30 PM"]);
  assert.equal(zoneLabel(ZONE), "Eastern time");
  assert.equal(whenLabel("2026-12-24T20:00:00Z", ZONE, NOW), "at 3:00 PM");
  assert.equal(whenLabel("2026-12-25T12:00:00Z", ZONE, NOW), "tomorrow at 7:00 AM");
  assert.equal(whenLabel("2026-12-27T12:00:00Z", ZONE, NOW), "on Sunday at 7:00 AM");
  // Already the 25th in UTC, still the 24th here.
  assert.equal(whenLabel("2026-12-25T03:00:00Z", ZONE, NOW), "at 10:00 PM");
  assert.equal(nextDailyLabel("07:00", ZONE, NOW), "tomorrow at 7:00 AM");
  assert.equal(nextDailyLabel("12:00", ZONE, NOW), "today at 12:00 PM");
});

test("a saved time that isn't on the list is offered in its place", () => {
  assert.ok(!reportTimes().includes("07:15"));
  const times = reportTimes("07:15");
  assert.equal(times[times.indexOf("07:00") + 1], "07:15");
});

test("the controls say what happens next", () => {
  assert.deepEqual(reportLine(watch(), NOW), { lead: "Next report: ", strong: "tomorrow at 7:00 AM" });
  assert.deepEqual(reportLine(watch({ cadence: "weekly", next_at: "2026-12-31T12:00:00Z" }), NOW),
    { lead: "Next weekly report: ", strong: "on Thursday, December 31, at 7:00 AM" });
  assert.equal(reportLine(watch({ state: "paused" }), NOW).strong, "Paused.");
  assert.equal(reportLine(watch({ state: "stopped" }), NOW).strong, "Stopped.");
  // next_at is the retry here; the daily time is what the controls promise.
  assert.equal(reportLine(watch({ report: report("no_sources"), next_at: "2026-12-24T14:30:00Z" }), NOW).strong, "tomorrow at 7:00 AM");
  assert.equal(reportLine(watch({ topic: "tech", label: "Tech", report: report("written") }), NOW).topic, "Tech");
});

test("a feed that didn't answer is named, and the count is what's left", () => {
  assert.equal(missingLine(report("written")), null);
  assert.equal(missingLine(report("written", { missing: ["NASA"] })), "NASA’s feed didn’t answer today. This is from the other three.");
  assert.equal(missingLine(report("written", { missing: ["NASA", "ESA"] })), "The feeds of NASA and ESA didn’t answer today. This is from the other two.");
  assert.equal(missingLine(report("no_sources", { missing: ["A", "B", "C", "D"] })), null);
});

test("the page's title never claims a report that isn't there", () => {
  const title = (value: ReportWatch, localModel = false) => reportHeading(value, { bot: "Jo", localModel });
  assert.match(title(watch({ report: report("collecting") })).title, /on its way$/);
  assert.match(title(watch({ report: report("writing") }), true).subtitle, /on this computer/);
  assert.deepEqual(title(watch({ report: report("written", { missing: ["NASA"] }) })), {
    title: "Your first space report is in", subtitle: "Thursday, December 24. Written by Jo from 3 of 4 sources." });
  assert.match(title(watch({ report: report("headlines") })).subtitle, /not written up/);
  assert.equal(title(watch({ report: report("no_sources") })).title, "Your install is ready");
  assert.equal(title(watch({ first: false, report: report("nothing_new") })).title, "Nothing new in space today");
});

test("the bot says hello once the first report is out, however it went", () => {
  for (const status of ["collecting", "writing"] as const) {
    assert.equal(isFirstReportDue(watch({ report: report(status) })), true, status);
  }
  for (const status of ["written", "headlines", "no_sources", "nothing_new"] as const) {
    assert.equal(isFirstReportDue(watch({ report: report(status) })), false, status);
  }
  assert.equal(isFirstReportDue(watch()), true, "not started yet");
  assert.equal(helloLine(watch({ report: report("written") }), "Jo").line, "Hi, I’m Jo. Your first space report is ready.");
  assert.equal(helloLine(null, "Jo").line, "Hi, I’m Jo. I’m here when you need me.");
});
