import assert from "node:assert/strict";
import test from "node:test";
import { comingUpWhen, cronText, parseComingUpChanged, sortComingUp, type ComingUpItem, type ReminderItem } from "./comingUp";

const DENVER = "America/Denver";
const NOW = Date.parse("2026-12-24T22:00:00Z"); // Thursday, 3 PM in Denver
const reminder = (extra: Partial<ReminderItem>): ReminderItem => ({
  id: "a", schedule_id: "a", title: "Call", bot_id: "ada", kind: "once", at: "2026-12-25T01:00:00Z", cron: null, interval_seconds: null, ...extra,
});
const repeat = (extra: Partial<ReminderItem>, zone = DENVER) => comingUpWhen(reminder({ kind: "repeat", ...extra }), zone, NOW);

test("a reminder's day and time are the viewer's own", () => {
  const once = (at: string, zone = DENVER) => comingUpWhen(reminder({ at }), zone, NOW);
  assert.equal(once("2026-12-25T01:00:00Z"), "Today at 6:00 PM");
  assert.equal(once("2026-12-25T01:00:00Z", "Asia/Tokyo"), "Today at 10:00 AM");
  assert.equal(once("2026-12-25T14:17:00Z"), "Tomorrow at 7:17 AM");
  assert.equal(once("2026-12-28T16:00:00Z"), "Mon, Dec 28 at 9:00 AM");
  assert.equal(once("2027-01-15T16:00:00Z"), "Fri, Jan 15, 2027 at 9:00 AM");
});

test("a reminder that will ring says so", () => {
  assert.equal(comingUpWhen(reminder({ ring: true }), DENVER, NOW), "Phone call today at 6:00 PM");
  assert.equal(comingUpWhen(reminder({ ring: false }), DENVER, NOW), "Today at 6:00 PM");
});

test("a repeating one says how often", () => {
  const sunday = "2026-12-28T01:00:00Z"; // Sunday, 6 PM in Denver; Monday in Tokyo
  assert.equal(repeat({ cron: "0 18 * * 0", at: sunday }), "Every Sunday at 6:00 PM");
  assert.equal(repeat({ cron: "0 18 * * SUN", at: sunday }, "Asia/Tokyo"), "Every Monday at 10:00 AM");
  assert.equal(repeat({ cron: "0 18 * * *" }), "Every day at 6:00 PM");
  assert.equal(repeat({ cron: "0 18 * * 1-5" }), "Every weekday at 6:00 PM");
  // Thursday, 6 PM in Denver.
  assert.equal(repeat({ cron: "0 18 * * 1,4" }), "Mondays and Thursdays at 6:00 PM");
  assert.equal(repeat({ cron: "0 18 * * 1,4" }, "Asia/Tokyo"), "Repeats, next today at 10:00 AM");
  assert.equal(repeat({ cron: "0 18 * * 1,5" }), "Repeats, next today at 6:00 PM");
  assert.equal(repeat({ cron: "0 18 1 * *" }), "Repeats, next today at 6:00 PM");
  assert.equal(repeat({ cron: "*/5 * * * *" }), "Repeats, next today at 6:00 PM");
  assert.equal(repeat({ interval_seconds: 86_400 }), "Every day at 6:00 PM");
  assert.equal(repeat({ interval_seconds: 3600 }), "Every hour, next today at 6:00 PM");
  assert.equal(repeat({ interval_seconds: 7200 }), "Every 2 hours, next today at 6:00 PM");
  assert.equal(repeat({ interval_seconds: 3 * 86_400 }), "Every 3 days, next today at 6:00 PM");
});

test("a range that ends where it starts is every day, as the scheduler runs it", () => {
  assert.equal(cronText("0 9 * * 1"), "Every Monday at 9:00 AM");
  for (const days of ["1-1", "MON-MON", "7-7", "0-0", "0-7", "1-1,3"]) {
    assert.equal(cronText(`0 9 * * ${days}`), "Every day at 9:00 AM", days);
  }
  assert.equal(repeat({ cron: "0 18 * * 4-4" }), "Every day at 6:00 PM");
});

test("a report keeps its set time, and a missed reminder says why", () => {
  const report: ComingUpItem = { id: "r", title: "Tech report", bot_id: "ada", kind: "report", at: "2026-12-25T14:20:00Z", cadence: "daily", local_time: "07:00", timezone: DENVER };
  assert.equal(comingUpWhen(report, DENVER, NOW), "Every day at 7:00 AM");
  assert.equal(comingUpWhen({ ...report, cadence: "weekly" }, DENVER, NOW), "Every Friday at 7:00 AM");
  const missed = (reason: "failed" | "late" | "unknown", at = "2026-12-24T14:17:00Z") =>
    comingUpWhen({ id: "m", schedule_id: "a", run_id: "m", title: "Call", bot_id: "ada", kind: "missed", at, reason }, DENVER, NOW);
  assert.equal(missed("failed"), "Didn’t go off today at 7:17 AM. The bot couldn’t finish it.");
  assert.equal(missed("late", "2026-12-23T14:17:00Z"), "Didn’t go off yesterday at 7:17 AM. It couldn’t start in time.");
  assert.equal(missed("unknown"), "May not have gone off today at 7:17 AM.");
});

test("missed ones lead, then the newest reports, then the soonest", () => {
  const missed: ComingUpItem = { id: "m", schedule_id: "a", run_id: "m", title: "M", bot_id: null, kind: "missed", at: "2027-01-01T00:00:00Z", reason: "late" };
  const fresh = (id: string, at: string): ComingUpItem => ({ id, report_id: id, title: "Tech report", bot_id: "ada", kind: "new_report", status: "written", at });
  const items = [reminder({ id: "late", at: "2026-12-26T00:00:00Z" }), fresh("older", "2026-12-23T08:00:00Z"), reminder({ id: "soon" }), fresh("newer", "2026-12-24T08:00:00Z"), missed];
  assert.deepEqual(sortComingUp(items).map((item) => item.id), ["m", "newer", "older", "soon", "late"]);
});

test("coming_up_changed frames carry the whole list", () => {
  const frame = { _type: "coming_up_changed", user_id: "sam", at: 5, items: [reminder({})], reminded: true };
  assert.deepEqual(parseComingUpChanged(frame), { user_id: "sam", at: 5, items: frame.items, reminded: true });
  assert.equal(parseComingUpChanged({ ...frame, _type: "look_at_changed" }), null);
  assert.equal(parseComingUpChanged({ ...frame, items: undefined }), null);
});
