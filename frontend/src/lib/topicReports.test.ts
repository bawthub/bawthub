import assert from "node:assert/strict";
import { test } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";
import { helloLine } from "@/app/start/hello";
import {
  clockLabel, isFirstReportDue, missingLine, nextDailyLabel, offersPhone, reportHeading, reportLine, reportName, reportTimes, topicChoice,
  topicFindings, whenLabel, zoneLabel,
  type ReportStatus, type ReportWait, type ReportWatch, type TopicReport,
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

const HEADLINE = [{ text: "Story", source: "a", url: "https://example.com/a" }];
const offers = (status: ReportStatus, items = HEADLINE, extra: Partial<ReportWatch> = {}) =>
  offersPhone(watch({ report: report(status, { items }), ...extra }));

test("a written report offers the phone", () => assert.equal(offers("written"), true));

test("a headlines-only report offers the phone too", () => {
  assert.equal(offers("headlines"), true);
  // The bot picked none of them, so the page shows the headlines it found.
  assert.equal(offers("nothing_new"), true);
});

test("a failed report doesn't offer the phone", () => assert.ok(!offers("no_sources") && !offers("failed")));

test("an empty report, or none yet, doesn't offer the phone", () => {
  assert.equal(offers("nothing_new", []), false);
  assert.equal(offers("collecting", []), false);
  assert.equal(offers("writing"), false);
  assert.equal(offersPhone(watch()), false);
  assert.equal(offersPhone(null), false);
});

test("No thanks keeps the phone offer away, whatever the next report is", () => {
  for (const status of ["written", "headlines", "nothing_new"] as const) assert.equal(offers(status, HEADLINE, { phone_declined: true }), false);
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
  for (const status of ["no_sources", "failed"] as const) {
    assert.equal(reportLine(watch({ report: report(status), next_at: "2026-12-24T14:30:00Z" }), NOW).strong, "tomorrow at 7:00 AM");
  }
  assert.equal(reportLine(watch({ topic: "tech", label: "Tech", report: report("written") }), NOW).topic, "Tech");
});

test("under a notice that gives the next run, a weekly report's controls don't repeat it", () => {
  const weekly = (extra: Partial<ReportWatch>) => reportLine(watch({ cadence: "weekly", next_at: "2026-12-31T12:00:00Z", ...extra }), NOW, true);
  for (const status of ["no_sources", "failed"] as const) {
    assert.deepEqual(weekly({ report: report(status) }), { lead: "Weekly report", strong: "" });
    assert.deepEqual(weekly({ report: report(status), topic: "tech", label: "Tech" }), { lead: "Weekly report: ", strong: "Tech" });
  }
  assert.equal(weekly({ report: report("failed"), state: "paused" }).strong, "Paused.");
  assert.equal(weekly({ report: report("written") }).strong, "on Thursday, December 31, at 7:00 AM");
  // The daily time isn't the retry the notice gives, so it stays.
  const daily = (next_at: string, extra: Partial<ReportWatch> = {}) => reportLine(watch({ report: report("failed"), next_at, ...extra }), NOW, true);
  assert.equal(daily("2026-12-24T14:30:00Z").strong, "tomorrow at 7:00 AM");
  assert.deepEqual(daily("2026-12-25T12:00:00Z"), { lead: "Daily report", strong: "" }, "out of tries, the next run is the daily one");
  assert.deepEqual(daily("2026-12-25T12:00:00Z", { topic: "tech", label: "Tech" }), { lead: "Daily report: ", strong: "Tech" });
});

test("a request that hasn't started never says it is being worked on", async () => {
  const { default: ReportCard } = await import("@/app/start/ReportCard");
  const shown = (waiting: ReportWait | null) => {
    const value = watch({ report: report("collecting", { waiting }) });
    return { heading: reportHeading(value, { bot: "Jo", localModel: false }), hello: helloLine(value, "Jo"),
      card: renderToStaticMarkup(createElement(MemoryRouter, null, createElement(ReportCard, { watch: value, bot: "Jo" }))) };
  };
  const held = shown({ kind: "system_hold", gate: "user_stop", until: "2026-12-25T01:03:00Z" });
  assert.deepEqual(held.heading, { title: "Space report waiting", subtitle: "Paused after Stop until 8:03 PM." });
  assert.match(held.card, /href="\/chat\/bot"[^>]*>Open chat<\/a> to send it now or cancel\./);
  assert.deepEqual(held.hello, { line: "Your report is waiting.", action: "Chat" });
  const busy = shown({ kind: "turn_running", gate: null, until: null });
  assert.equal(busy.heading.subtitle, "Starts when Jo is free.");
  for (const { heading, card } of [held, busy]) assert.doesNotMatch(heading.title + heading.subtitle + card, /ollecting|minute|on its way/);
  const started = shown(null);
  assert.match(started.heading.title, /on its way$/);
  assert.match(started.card, /Collecting today’s space news\./);
});

test("a source that didn't answer is named, and the count is what's left", () => {
  assert.equal(missingLine(report("written")), null);
  assert.equal(missingLine(report("written", { missing: ["NASA"] })), "NASA didn’t answer today. This is from the other three.");
  assert.equal(missingLine(report("written", { missing: ["NASA", "ESA"] })), "NASA and ESA didn’t answer today. This is from the other two.");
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
  for (const status of ["written", "headlines", "no_sources", "failed", "nothing_new"] as const) {
    assert.equal(isFirstReportDue(watch({ report: report(status) })), false, status);
  }
  assert.equal(isFirstReportDue(watch()), true, "not started yet");
  assert.equal(helloLine(watch({ report: report("written") }), "Jo").line, "Your first space report is ready.");
  assert.equal(helloLine(null, "Jo").line, "Jo is here when you need a hand.");
});

test("a topic is a ready-made one or whatever was typed", () => {
  assert.deepEqual(["space", " World News ", "AI", "  Formula 1 ", " ? ", ""].map(topicChoice), ["space", "world", "AI", "Formula 1", null, null]);
});

test("the topic box says what a topic finds, and that an empty check was only a quick look", () => {
  const check = { topic: "AI", label: "AI", ready_made: false, answered: true };
  assert.equal(topicFindings({ ...check, count: 23 }), "23 stories about “AI” in the last 24 hours.");
  assert.equal(topicFindings({ ...check, label: "Railway museums and heritage steam trains", count: 0 }),
    "Nothing in a quick look. Your report will search further.", "a long name is left out, so the buttons stay put");
  assert.equal(topicFindings({ refused: "Keep it shorter." }), "Keep it shorter.");
  assert.match(topicFindings({ ...check, count: 0 }), /^Nothing about “AI” in a quick look\./);
  assert.match(topicFindings({ ...check, answered: false, count: 0 }), /^The news search didn’t answer/);
});

test("a typed topic counts the sources its stories came from", () => {
  const item = (source: string) => ({ text: "A line.", source, url: `https://example.com/${source}` });
  const told = (items: TopicReport["items"]) => watch({ topic: "AI", label: "AI", noun: "AI", report: report("written", { topic: "AI", source_count: 0, noun: "AI", items }) });
  const subtitle = (value: ReportWatch) => reportHeading(value, { bot: "Jo", localModel: false }).subtitle;
  assert.match(subtitle(told([item("A"), item("B"), item("A")])), /Written by Jo from 2 sources\.$/);
  assert.doesNotMatch(subtitle(watch({ report: report("nothing_new", { source_count: 0 }) })), /0 sources/);
});

test("headlines that fill a short report are told apart from what was written", async () => {
  const item = (source: string, headline = false) => ({ text: `Line ${source}`, source, url: `https://example.com/${source}`, headline });
  const value = (...items: TopicReport["items"]) => watch({ report: report("written", { source_count: 0, items }) });
  const { default: ReportCard } = await import("@/app/start/ReportCard");
  const card = (shown: ReportWatch) => renderToStaticMarkup(createElement(ReportCard, { watch: shown, bot: "Jo" }));
  const filled = value(item("A"), item("B", true), item("C", true));
  assert.match(card(filled), /Line A.*More headlines, not written up:.*Line B.*Line C/s);
  // Without hover nothing tells a dead source name from the live one above it, so both parts open the story.
  assert.match(card(filled), /<a href="https:\/\/example\.com\/B"(?:(?!<\/a>).)*Line B(?:(?!<\/a>).)*>B<svg/s);
  assert.match(reportHeading(filled, { bot: "Jo", localModel: true }).subtitle, /Written by Jo from 1 source\.$/);
  assert.match(card(value(item("A"), item("B", true))), /One more headline, not written up:/);
  assert.doesNotMatch(card(value(item("A"))), /not written up/);
  const quiet = watch({ first: false, report: report("nothing_new"), previous: filled.report });
  assert.match(card(quiet), /Line A.*not written up:.*Line B/s);
});

test("an earlier report is named by when it really came", () => {
  const name = (slot: string) => reportName(slot, ZONE, NOW);
  assert.equal(name("2026-12-24T12:00:00Z"), "today’s 7:00 AM report");
  // Already the 24th in UTC, still the 23rd here.
  assert.equal(name("2026-12-24T03:00:00Z"), "yesterday’s report");
  assert.equal(name("2026-12-21T12:00:00Z"), "Monday’s report");
  assert.equal(name("2026-12-17T12:00:00Z"), "the December 17 report");
});

test("a quiet second run doesn't deny the news the first one had", () => {
  const quiet = (slot: string) => watch({ first: false, report: report("nothing_new"), previous: report("written", { id: "r0", slot }) });
  assert.equal(reportHeading(quiet("2026-12-24T12:00:00Z"), { bot: "Jo", localModel: false }).title, "Nothing else new in space today");
  assert.equal(helloLine(quiet("2026-12-23T12:00:00Z"), "Jo").line, "Nothing new in space today.");
});

test("stories the model picked none of are shown, never told as no news", async () => {
  const items = [{ text: "Sixers win at home", source: "A", url: "https://example.com/a" }];
  const topic = "Pennsylvania pro and college sports";
  const typed = { topic, label: topic, noun: topic };
  const value = watch({ ...typed, report: report("nothing_new", { ...typed, source_count: 0, items }) });
  assert.deepEqual(reportHeading(value, { bot: "Jo", localModel: true }), {
    title: `One headline about ${topic}`, subtitle: "Thursday, December 24. From 1 source, not written up." });
  assert.equal(helloLine(value, "Jo").line, "One headline is in.");
  const two = watch({ ...typed, report: report("nothing_new", { ...typed, source_count: 0, items: [...items, { ...items[0], url: "https://example.com/b" }] }) });
  assert.equal(reportHeading(two, { bot: "Jo", localModel: true }).title, `Today’s ${topic} headlines are in`);
  assert.equal(helloLine(two, "Jo").line, "Today’s headlines are in.");
  const { default: ReportCard } = await import("@/app/start/ReportCard");
  const card = (shown: ReportWatch) => renderToStaticMarkup(createElement(ReportCard, { watch: shown, bot: "Jo" }));
  assert.match(card(two), /Jo didn’t pick any of these.*href="https:\/\/example\.com\/a"/s);
  assert.match(card(value), /Jo found one headline and didn’t pick it.*href="https:\/\/example\.com\/a"/s);
  assert.doesNotMatch(card(value), /any of these|headlines/);
  assert.doesNotMatch(card(value), /Jo found no|didn’t answer/);
  assert.match(card(watch({ report: report("nothing_new") })), /Jo found no space news from the last 24 hours/);
});

test("earlier stories on a quiet day are labelled as earlier, never as today's", async () => {
  const items = ["a", "b"].map((id) => ({ text: `Story ${id}`, source: id, url: `https://example.com/${id}`, earlier: true }));
  const value = watch({ first: false, report: report("nothing_new", { source_count: 0, items }), previous: report("written", { id: "r0", slot: "2026-12-23T12:00:00Z" }) });
  assert.deepEqual(reportHeading(value, { bot: "Jo", localModel: false }), {
    title: "Nothing new in space today", subtitle: "Thursday, December 24. Checked at 9:00 AM." });
  assert.equal(helloLine(value, "Jo").line, "Nothing new in space today.");
  const { default: ReportCard } = await import("@/app/start/ReportCard");
  const card = renderToStaticMarkup(createElement(ReportCard, { watch: value, bot: "Jo" }));
  assert.match(card, /Nothing new since .*A few earlier stories that didn’t make a report:.*href="https:\/\/example\.com\/a"/s);
  assert.doesNotMatch(card, /didn’t pick any/);
});

test("a failed run promises no report that day", () => {
  const subtitle = (slot: string) => reportHeading(
    watch({ first: false, report: report("no_sources"), previous: report("written", { id: "r0", slot }) }), { bot: "Jo", localModel: false }).subtitle;
  assert.equal(subtitle("2026-12-24T12:00:00Z"), "Thursday, December 24. An earlier report came at 7:00 AM.");
  assert.equal(subtitle("2026-12-23T12:00:00Z"), "Thursday, December 24.");
});

test("a report being made shows no stories, and one that failed says so as the app, with a way to try now", async () => {
  const tomorrow = new Date(Date.now() + 86_400_000).toISOString();
  const { default: ReportCard } = await import("@/app/start/ReportCard");
  const card = (status: ReportStatus, missing: string[] = [], over: Partial<ReportWatch> = {}) => renderToStaticMarkup(createElement(ReportCard, {
    watch: watch({ report: report(status, { missing }), next_at: tomorrow, ...over }), bot: "Jo" }));
  assert.match(card("collecting"), /Collecting today’s space news\./);
  assert.match(card("writing"), /Jo is writing your report\./);
  assert.match(card("headlines"), /Jo couldn’t write this report\./);
  assert.doesNotMatch(card("headlines"), /didn’t answer/, "the model may never have been asked");
  assert.match(card("failed"), /Jo couldn’t finish this report.*Next run tomorrow at \d+:\d\d [AP]M\..*Try now/s);
  assert.doesNotMatch(card("failed"), /tried again|went wrong|still to come/);
  for (const state of ["paused", "stopped"] as const) assert.doesNotMatch(card("failed", [], { state }), /Try now|Next run/);
  assert.match(card("no_sources"), /Couldn’t get today’s news.*The news search isn’t working right now\. Next run/s);
  assert.match(card("no_sources", ["A", "B", "C", "D"]), /Couldn’t get today’s news.*None of the 4 sources answered.*Try now/s);
  const one = card("no_sources", [], { report: report("no_sources", { source_count: 1, missing: ["Brave"] }) });
  assert.match(one, /The news search isn’t working right now\./);
  assert.doesNotMatch(one, /offline/, "one search failing says nothing about the computer");
  assert.equal(helloLine(watch({ report: report("failed") }), "Jo").line, "Jo couldn’t finish this report.");
});
