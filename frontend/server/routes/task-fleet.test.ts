// TASK-1754: the fleet view's per-bot pick and stale rule (buildFleetView).
import type { TaskRef } from "@/lib/wire/tasks";
import assert from "node:assert/strict";
import { test } from "node:test";
import { buildFleetView, STALE_HOURS } from "./task-fleet";
import type { TurnTask } from "../lib/turnTasks";

const NOW = Date.parse("2026-11-04T12:00:00Z");
const NONE: readonly { id: string; bot_id: string }[] = [];
const active = (bot: string, task: string) => ({ id: `${bot}-${task}`, bot_id: bot });
const ref = (id: string): TaskRef => ({ id, shortId: id.toUpperCase(), title: `title ${id}`, status: "IN_PROGRESS" });
const refs = new Map([["TASK-1", ref("task-1")], ["TASK-2", ref("task-2")], ["TASK-3", ref("task-3")]]);
const turn = (bot: string, task: string, ended: string | null, started = "2026-11-04T11:00:00Z"): TurnTask => ({
  turn_id: `${bot}-${task}`, bot_id: bot, task_ref: task, source: "delivery", started_at: started, ended_at: ended,
});

test("a running turn's task wins over a newer-listed ended one; else the newest ended", () => {
  const view = buildFleetView([
    turn("al", "TASK-2", "2026-11-04T11:30:00Z"),
    turn("al", "TASK-1", null),
    turn("vex", "TASK-3", "2026-11-04T11:20:00Z"),
    turn("vex", "TASK-2", "2026-11-04T10:00:00Z"),
  ], refs, [], NOW, [active("al", "TASK-1")]);
  assert.equal(view.bots.al.task.id, "task-1");
  assert.equal(view.bots.al.running, true);
  assert.equal(view.bots.vex.task.id, "task-3");
  assert.equal(view.bots.vex.running, false);
  assert.equal(view.bots.vex.at, "2026-11-04T11:20:00Z");
});

test("unknown refs are skipped", () => {
  const view = buildFleetView([turn("al", "TASK-404", null), turn("al", "TASK-1", "2026-11-04T11:00:00Z")], refs, [], NOW, NONE);
  assert.equal(view.bots.al.task.id, "task-1");
});

test("stale: Doing, owner idle, no turn on it or update within the threshold", () => {
  const old = new Date(NOW - 30 * 3_600_000);
  const fresh = new Date(NOW - 1 * 3_600_000);
  const view = buildFleetView([turn("al", "TASK-1", null)], refs, [
    { id: "task-1", updatedAt: old, agentBotId: "al" },    // being worked on: not stale
    { id: "task-2", updatedAt: old, agentBotId: "nova" },  // quiet, owner idle: stale
    { id: "task-9", updatedAt: fresh, agentBotId: "nova" }, // just moved to Doing: not yet
  ], NOW, NONE);
  assert.deepEqual(view.stale, ["task-2"]);
  assert.equal(view.windowHours, STALE_HOURS);
});

test("TASK-1597: a turn that ended before the threshold doesn't keep a task fresh", () => {
  const old = new Date(NOW - 30 * 3_600_000);
  const view = buildFleetView([
    turn("nova", "TASK-2", "2026-11-04T05:00:00Z", "2026-11-04T04:00:00Z"), // 7h ago: too old
    turn("caid", "TASK-3", "2026-11-04T10:00:00Z"),                         // 2h ago: recent
  ], refs, [
    { id: "task-2", updatedAt: old, agentBotId: "nova" },
    { id: "task-3", updatedAt: old, agentBotId: "caid" },
  ], NOW, NONE);
  assert.deepEqual(view.stale, ["task-2"]);
});

test("TASK-1597: an owner busy in a running turn on other work isn't flagged", () => {
  const old = new Date(NOW - 30 * 3_600_000);
  const view = buildFleetView([turn("al", "TASK-3", null)], refs, [
    { id: "task-1", updatedAt: old, agentBotId: "al" },   // owner running elsewhere
    { id: "task-2", updatedAt: old, agentBotId: null },   // no owner: flagged
  ], NOW, NONE);
  assert.deepEqual(view.stale, ["task-2"]);
});

test("TASK-1597: an owner running a turn with no resolved task isn't flagged", () => {
  // The task feed drops unattributed turns; the running-turn list still has them.
  const old = new Date(NOW - 30 * 3_600_000);
  const doing = [
    { id: "task-1", updatedAt: old, agentBotId: "byte" },
    { id: "task-2", updatedAt: old, agentBotId: "nova" },
  ];
  assert.deepEqual(buildFleetView([], refs, doing, NOW, [active("byte", "unattributed")]).stale, ["task-2"]);
});

test("TASK-1597: unknown execution preserves history but proves neither a current link nor stale cards", () => {
  const old = new Date(NOW - 30 * 3_600_000);
  const view = buildFleetView([turn("al", "TASK-1", null), turn("al", "TASK-2", "2026-11-04T10:00:00Z")], refs, [
    { id: "task-3", updatedAt: old, agentBotId: "nova" },
  ], NOW, null);
  assert.equal(view.available, true);
  assert.equal(view.executing, null);
  assert.equal(view.bots.al.task.id, "task-2");
  assert.equal(view.bots.al.running, false);
  assert.deepEqual(view.stale, []);
});

test("llm-bawt unreadable: unavailable, nothing stale", () => {
  const view = buildFleetView(null, refs, [{ id: "task-2", updatedAt: new Date(0), agentBotId: "al" }], NOW, NONE);
  assert.deepEqual(view, { available: false, windowHours: STALE_HOURS, bots: {}, executing: [], stale: [] });
});

test("TASK-2582: execution follows the exact contributor turn, not an owner's card or another open row", () => {
  const view = buildFleetView([
    turn("contributor", "TASK-2", null), // unconfirmed open row; would win by sort order
    turn("contributor", "TASK-1", null),
  ], refs, [{ id: "task-1", updatedAt: new Date(0), agentBotId: "owner" }], NOW,
  [active("contributor", "TASK-1"), active("unlinked", "unattributed")]);
  assert.deepEqual(view.executing, ["contributor", "unlinked"]);
  assert.equal(view.bots.contributor.task.id, "task-1");
  assert.equal(view.bots.contributor.running, true);
  assert.equal(view.bots.owner, undefined);
  assert.equal(view.bots.unlinked, undefined);
  assert.deepEqual(view.stale, []);
});
