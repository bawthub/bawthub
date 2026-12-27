import assert from "node:assert/strict";
import test from "node:test";
import type { CompanionMemoryStatus, CompanionMemoryUpdate, CompanionMoment } from "@/lib/api-types";
import {
  applyEvent, comesUp, dayLabel, groupSummary, inTab, isEventFor, memoryNote, nightWord, recentTag, retryWord,
  statusDot, statusView, updateGroups, whenLabel, whyForgotten, type CompanionMemoryData,
} from "./companionMemory";

/** 9 AM on Dec 24, wherever the test runs. */
const now = new Date(2026, 11, 24, 9).getTime();
const at = (day: number, hour: number, minute = 0) => new Date(2026, 11, day, hour, minute).toISOString();

const memory = (id: string, more: Partial<CompanionMoment> = {}): CompanionMoment => ({
  id, user_id: "sam", what: id, kind: null, told_at: at(10, 12), significance: 3, follow_up_after: null, status: "active",
  user_edited: false, old_versions: [], source_count: 0, retired_by: null, retired_why: null, retired_at: null, ...more,
});
const update = (id: string, more: Partial<CompanionMemoryUpdate> = {}): CompanionMemoryUpdate => ({
  id, day: "2026-12-23", status: "done", at: at(24, 3, 4), added: [], revised: [], retired: [], run_id: null,
  messages_read: 0, discarded: false, ...more,
});
const status = (more: Partial<CompanionMemoryStatus> = {}): CompanionMemoryStatus => ({
  on: true, can_update: true, cannot_update_reason: null, updating: false, last_saved_at: null, off_since: null,
  waiting: { messages: 0, from_you: 0 }, first_update: null, in_mind: [], problem: null, updates: [], ...more,
});
const problem = (more: object = {}) => ({
  update_id: "u", kind: "failed" as const, detail: "", since: at(24, 3), retry_at: null, tried_at: null, nights: 1, held: null, ...more,
});

test("dates read as words, in local days", () => {
  assert.equal(whenLabel(at(24, 3, 4), now), "Today, 3:04 AM");
  assert.equal(dayLabel(at(23, 23, 59), now), "Yesterday");
  assert.equal(dayLabel(at(22, 3), now), "Dec 22");
  assert.equal(dayLabel(new Date(2025, 11, 22, 3).toISOString(), now), "Dec 22, 2025");
  assert.deepEqual([at(24, 3), at(24, 8), at(23, 3), at(20, 3)].map((d) => nightWord(d, now)),
    ["last night", "today", "yesterday", "on Dec 20"]);
  assert.equal(retryWord(at(24, 10, 10), now), "at 10:10 AM");
  assert.equal(retryWord(at(25, 3, 0), now), "tonight at about 3 AM");
  assert.equal(retryWord(at(24, 8), now), "shortly");
});

test("a follow-up shows on its own local day, and not once it has passed or the memory is muted", () => {
  const due = (day: string, more = {}) => comesUp(memory("a", { follow_up_after: day, ...more }), now);
  assert.equal(due("2027-01-06"), "Comes up Jan 6, 2027");
  assert.equal(due("2026-12-29"), "Comes up Dec 29");
  assert.equal(due("2026-12-24"), "Comes up today");
  assert.equal(due("2026-12-23"), null);
  assert.equal(due("2026-12-29", { status: "muted" }), null);
});

test("the parts of one run read as one update, each memory once", () => {
  const groups = updateGroups([
    update("u3", { run_id: "r2", added: ["a", "b"], messages_read: 40 }),
    update("u2", { run_id: "r2", at: at(24, 3, 1), added: ["c"], revised: ["a", "d"], retired: ["c"], messages_read: 6 }),
    update("u1", { status: "waiting" }),
    update("u0", { at: at(23, 3) }),
  ]);
  assert.equal(groups.length, 2);
  assert.deepEqual(groups[0].changes, [
    { id: "a", kind: "New" }, { id: "b", kind: "New" }, { id: "d", kind: "Changed" }, { id: "c", kind: "Forgotten" },
  ]);
  assert.deepEqual([groups[0].read, groups[0].at], [46, at(24, 3, 4)]);
  assert.equal(groupSummary(groups[0]), "2 new, 1 changed, 1 forgotten");
  assert.equal(groupSummary(groups[1]), "Nothing worth keeping");
  assert.equal(groupSummary(updateGroups([update("u", { discarded: true })])[0]), "Discarded by you");
});

test("the New tag lasts a day and goes when the user rewords the memory", () => {
  const [latest] = updateGroups([update("u", { added: ["a"], retired: ["z"] })]);
  assert.deepEqual(recentTag(memory("a"), latest, now), { kind: "New", when: "last night" });
  assert.equal(recentTag(memory("a"), latest, now + 24 * 3_600_000), null);
  assert.equal(recentTag(memory("a", { status: "muted" }), latest, now), null);
  assert.equal(recentTag(memory("a", { old_versions: [{ what: "x", until: at(24, 8), by: "user" }] }), latest, now), null);
  assert.equal(recentTag(memory("b"), latest, now), null);
});

test("the status box shows what matters most", () => {
  const view = (more: Partial<CompanionMemoryStatus>) => statusView(status(more));
  const held = { touched: 3, of: 8, revise: [], drop: [], add: [] };
  const done = { updates: [update("u")] };
  assert.equal(view({ on: false, updating: true, problem: problem() }), "off");
  assert.equal(view({ can_update: false, problem: problem() }), "cannot");
  assert.equal(view({ first_update: { day: 3, days: 30 }, updating: true }), "first");
  assert.equal(view({ first_update: { day: 3, days: 30 }, problem: problem() }), "missed");
  assert.equal(view({ updating: true, problem: problem() }), "updating");
  assert.equal(view({ problem: problem({ kind: "refused", held, nights: 3 }) }), "held");
  assert.equal(view({ problem: problem({ kind: "refused" }) }), "put-aside");
  assert.equal(view({ problem: problem({ nights: 2 }) }), "missed-nights");
  assert.equal(view({}), "none");
  assert.equal(view(done), "normal");
  assert.deepEqual((["normal", "held", "missed-nights", "off"] as const).map(statusDot), ["ok", "warn", "bad", "off"]);
});

test("a live change updates, adds and deletes memories; an older one never undoes a newer one", () => {
  const old: CompanionMemoryData = { memories: [memory("a"), memory("b")], status: status(), ts: 10, seen: {}, rev: 1 };
  const event = {
    bot_id: "helper", user_id: "Sam", ts: 11, status: status({ updating: true }),
    memories: [memory("a", { what: "newer" }), memory("c")], deleted: ["b"],
  };
  const next = applyEvent(old, event);
  assert.deepEqual(next.memories.map((m) => m.what), ["newer", "c"]);
  assert.deepEqual([next.status.updating, next.ts, next.rev], [true, 11, 2]);
  // One arriving late still brings its own memories, but not an old status or an old copy of a newer row.
  const late = applyEvent(next, {
    ...event, ts: 10.5, status: status(), memories: [memory("a", { what: "older" }), memory("b"), memory("d")], deleted: ["c"],
  });
  assert.deepEqual(late.memories.map((m) => [m.id, m.what]).sort(), [["a", "newer"], ["c", "c"], ["d", "d"]]);
  assert.deepEqual([late.status, late.ts, late.rev], [next.status, 11, 2]);
  assert.equal(isEventFor(event, "helper", "sam"), true);
  assert.equal(isEventFor(event, "other", "sam"), false);
  assert.equal(isEventFor(event, "helper", "ann"), false);
  assert.equal(isEventFor(null, "helper", "sam"), false);
});

test("the list, the reasons and the settings line", () => {
  const rows = [
    memory("old", { told_at: at(1, 9) }), memory("new", { told_at: at(20, 9) }), memory("quiet", { status: "muted" }),
    memory("gone", { status: "retired", retired_by: "bot", retired_why: "The trip is over.", retired_at: at(24, 3) }),
    memory("mine", { status: "retired", retired_by: "user", retired_at: at(18, 9) }),
  ];
  assert.deepEqual(inTab(rows, "active").map((m) => m.id), ["new", "old"]);
  assert.deepEqual(inTab(rows, "retired").map((m) => whyForgotten(m, "Helper", now)),
    ["Helper let this go last night: the trip is over.", "You forgot this on Dec 18."]);
  const data = { memories: rows, status: status({ updates: [update("u")] }), ts: 0, seen: {}, rev: 1 };
  assert.equal(memoryNote(data, now), "3 memories. Last update today, 3:04 AM.");
  assert.equal(memoryNote({ ...data, memories: [rows[0]], status: status() }, now), "1 memory. No update yet.");
});
