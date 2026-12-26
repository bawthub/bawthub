import assert from "node:assert/strict";
import test from "node:test";
import { DEFAULT_FISHEYE, falloff, fisheyeWarp, markScale, nearestIndex, placeLabels } from "./fisheye";
import {
  baseMarkPositions, buildTimelineMarks, conversationColor, formatGap, isFocusableMark, visibleMarkRange,
} from "./timelineMarks";
import { addDays, daysBetween, formatClock, formatDayLabel, localDateKey, relativeDayLabel, relativeSection } from "./timelineDates";
import {
  heatLevel, isTimelineRange, monthGrid, rangeLabel, resolveRange, summarizeDays, windowDays,
} from "./timelineRange";
import type { TimelineIndex } from "@/lib/timelineTypes";

const P = DEFAULT_FISHEYE;

test("fisheye: identity when magnification is 1", () => {
  for (const x of [0, 13, 250, 700]) assert.equal(fisheyeWarp(x, 300, 700, { magnification: 1, radius: 80 }), x);
});

test("fisheye: focus is a fixed point and both ends are pinned", () => {
  for (const focus of [0, 5, 120, 350, 690, 700]) {
    assert.ok(Math.abs(fisheyeWarp(focus, focus, 700, P) - focus) < 1e-9, `focus ${focus}`);
    assert.ok(Math.abs(fisheyeWarp(0, focus, 700, P)) < 1e-9);
    assert.ok(Math.abs(fisheyeWarp(700, focus, 700, P) - 700) < 1e-9);
  }
});

test("fisheye: strictly monotonic, so marks never cross", () => {
  for (const focus of [0, 40, 350, 699]) {
    let prev = -Infinity;
    for (let x = 0; x <= 700; x += 0.5) {
      const y = fisheyeWarp(x, focus, 700, P);
      assert.ok(y > prev, `focus ${focus} x ${x}`);
      prev = y;
    }
  }
});

test("fisheye: Snark density (4.5px) becomes legible at the focus and compresses far away", () => {
  const near = fisheyeWarp(352.25, 350, 700, P) - fisheyeWarp(347.75, 350, 700, P);
  const far = fisheyeWarp(4.5, 350, 700, P) - fisheyeWarp(0, 350, 700, P);
  assert.ok(near >= 18, `near spacing ${near}`);
  assert.ok(far < 4.5 && far > 1, `far spacing ${far}`);
});

test("falloff/markScale: smooth 1→0 over the radius, scaled by strength", () => {
  assert.equal(falloff(0, 80), 1);
  assert.ok(Math.abs(falloff(40, 80) - 0.5) < 1e-12);
  assert.equal(falloff(80, 80), 0);
  assert.equal(falloff(-200, 80), 0);
  assert.equal(markScale(100, 100, 80, 3, 1), 3);
  assert.equal(markScale(100, 100, 80, 3, 0), 1);
});

test("nearestIndex honours eligibility", () => {
  assert.equal(nearestIndex([0, 10, 20], 12), 1);
  assert.equal(nearestIndex([0, 10, 20], 12, (i) => i !== 1), 2);
  assert.equal(nearestIndex([], 5), -1);
});

test("placeLabels: focus first, no overlaps, capped", () => {
  const positions = [0, 5, 10, 30, 50, 55, 80];
  const placed = placeLabels(positions, 4, 14, 10, () => true);
  assert.equal(placed[0], 4);
  for (const a of placed) for (const b of placed) if (a !== b) assert.ok(Math.abs(positions[a] - positions[b]) >= 14);
  assert.deepEqual(new Set(placed), new Set([4, 3, 6, 2]));
  assert.equal(placeLabels(positions, 4, 14, 2, () => true).length, 2);
  assert.deepEqual(placeLabels(positions, -1, 14, 5, () => true), []);
});

test("date helpers", () => {
  assert.equal(daysBetween("2026-02-27", "2026-03-02"), 3);
  assert.equal(daysBetween("2026-03-07", "2026-03-09"), 2); // across US DST start
  assert.equal(addDays("2026-03-07", 2), "2026-03-09");
  assert.equal(addDays("2026-03-01", -1), "2026-02-28");
  assert.equal(formatGap(9), "9 d");
  assert.equal(formatGap(21), "3 wk");
  assert.equal(formatGap(95), "3 mo");
  assert.equal(formatDayLabel("2026-09-29", 2026), "Tue, Sep 29");
  assert.equal(formatDayLabel("2025-12-31", 2026), "Wed, Dec 31, 2025");
  // 03:30 UTC Sep 30 is still Sep 29 in New York — must match the server bucket.
  assert.equal(localDateKey(Date.UTC(2026, 8, 30, 3, 30) / 1000, "America/New_York"), "2026-09-29");
  assert.equal(localDateKey(Date.UTC(2026, 8, 30, 3, 30) / 1000, "UTC"), "2026-09-30");
  assert.equal(formatClock(Date.UTC(2026, 8, 30, 3, 30) / 1000, "America/New_York"), "11:30 PM");
});

function day(date: string, sessionIds: string[] = ["s1"]) {
  const ts = Date.UTC(Number(date.slice(0, 4)), Number(date.slice(5, 7)) - 1, Number(date.slice(8, 10)), 16) / 1000;
  const segments = sessionIds.map((sid, i) => ({
    session_id: sid, first_message_id: `m-${date}-${sid}`, first_ts: ts + i * 600, last_ts: ts + i * 600 + 60,
    message_count: 2, user_prompt_count: 1,
  }));
  return {
    date, first_message_id: segments[0].first_message_id, first_ts: ts, last_ts: ts + 60,
    message_count: 4, user_prompt_count: 2, session_ids: sessionIds, segments,
  };
}

const INDEX: TimelineIndex = {
  bot_id: "snark",
  session_id: null,
  tz: "America/New_York",
  version: "v1",
  days: [day("2026-09-02"), day("2026-08-30"), day("2026-09-20", ["s1", "s2"]), day("2026-08-31")],
  sessions: [
    { id: "s1", title: "Timeline", label_source: "title", first_message_id: "m-2026-08-30-s1", first_ts: day("2026-08-30").first_ts, last_ts: 0, message_count: 10, status: "archived" },
    { id: "s2", title: null, label_source: "none", first_message_id: "m-2026-09-20-s2", first_ts: day("2026-09-20").first_ts + 600, last_ts: 0, message_count: 2, status: "active" },
  ],
};

const TODAY = "2026-09-30"; // a Wednesday; its week starts Sun Sep 27

test("relative sections and day names", () => {
  assert.equal(relativeSection("2026-09-30", TODAY), "Today");
  assert.equal(relativeSection("2026-09-29", TODAY), "Yesterday");
  assert.equal(relativeSection("2026-09-27", TODAY), "This week");
  assert.equal(relativeSection("2026-09-26", TODAY), "Last week");
  assert.equal(relativeSection("2026-09-20", TODAY), "Last week");
  assert.equal(relativeSection("2026-09-19", TODAY), "Sep");
  assert.equal(relativeSection("2025-12-31", TODAY), "Dec 2025");
  assert.equal(relativeDayLabel("2026-09-30", TODAY), "Today");
  assert.equal(relativeDayLabel("2026-09-29", TODAY), "Yesterday");
  assert.equal(relativeDayLabel("2026-09-28", TODAY), "Mon, Sep 28");
});

test("buildTimelineMarks: day dividers with relative sections, a coloured blip per conversation, gaps, now", () => {
  const marks = buildTimelineMarks(INDEX, TODAY);
  assert.deepEqual(marks.map((m) => m.key), [
    "day:2026-08-30", "convo:2026-08-30:s1",
    "day:2026-08-31", "convo:2026-08-31:s1",
    "day:2026-09-02", "convo:2026-09-02:s1",
    "gap:2026-09-20", "day:2026-09-20", "convo:2026-09-20:s1", "convo:2026-09-20:s2",
    "now",
  ]);
  assert.deepEqual(marks.map((m) => m.section), ["Aug", null, null, null, "Sep", null, null, "Last week", null, null, null]);
  assert.deepEqual(marks.map((m) => m.continued), [false, false, false, true, false, true, false, false, true, false, false]);
  assert.equal(marks[6].label, "2 wk");
  assert.equal(marks[7].label, "Sun, Sep 20");
  assert.equal(buildTimelineMarks(INDEX, "2026-09-21")[7].label, "Yesterday");
  // 16:00 UTC is noon in New York; s2 starts ten minutes later.
  assert.equal(marks[1].label, "12:00 PM · Timeline");
  // TASK-2061: no name and no first message falls back to the start date.
  assert.match(marks[9].label, /^12:10 PM · Conversation from Sep 20/);
  // TASK-2061: no JS cut; an unnamed thread uses its full first message line.
  const long = `${"Investigate the rail ".repeat(8)}end`;
  const named = buildTimelineMarks({ ...INDEX, sessions: INDEX.sessions.map((s) => s.id === "s2"
    ? { ...s, title: long.slice(0, 120), label_source: "first_prompt" as const, first_message_text: `${long}\nmore` } : s) }, TODAY);
  assert.equal(named[9].label, `12:10 PM · ${long}`);
  assert.equal(marks[9].messageId, "m-2026-09-20-s2");
  assert.equal(marks[7].messageId, null);
  assert.match(marks[3].ariaLabel, /^Timeline, Mon, Aug 31 12:00 PM: 2 messages, 1 prompt, continued$/);
  // A thread keeps its colour on every day it spans.
  assert.equal(marks[1].color, marks[8].color);
  assert.equal(marks[1].color, conversationColor("s1"));
  assert.notEqual(marks[8].color, marks[9].color);
  assert.equal(marks[0].color, null);
  assert.deepEqual(marks.map((m) => isFocusableMark(m)), [false, true, false, true, false, true, false, false, true, true, true]);
});

test("ranges: recent keeps a floor of active days, custom is exact, all is everything", () => {
  const dates = (range: Parameters<typeof resolveRange>[0], today = TODAY) =>
    windowDays(INDEX.days, resolveRange(range, today)).map((d) => d.date);
  // Only 2 active days in the last 30, under the 7-day floor: reach back for more.
  assert.deepEqual(dates({ kind: "recent", days: 30 }), ["2026-08-30", "2026-08-31", "2026-09-02", "2026-09-20"]);
  assert.deepEqual(windowDays(INDEX.days, { since: "2026-09-01", until: null, minDays: 1 }).map((d) => d.date), ["2026-09-02", "2026-09-20"]);
  // Seven-day default is a strict calendar window, even for idle bots.
  assert.deepEqual(dates({ kind: "recent", days: 7 }, "2026-12-01"), []);
  assert.deepEqual(dates({ kind: "recent", days: 7 }), []);
  assert.deepEqual(dates({ kind: "recent", days: 7 }, "2026-09-22"), ["2026-09-20"]);
  // Wider explicit recent presets retain the active-day fallback.
  assert.deepEqual(dates({ kind: "recent", days: 30 }, "2026-12-01"), ["2026-08-30", "2026-08-31", "2026-09-02", "2026-09-20"]);
  assert.deepEqual(dates({ kind: "custom", from: "2026-09-02", to: "2026-08-31" }), ["2026-08-31", "2026-09-02"]);
  assert.deepEqual(dates({ kind: "custom", from: "2026-09-10", to: "2026-09-12" }), []);
  assert.equal(dates({ kind: "all" }).length, 4);
  assert.equal(windowDays([], resolveRange({ kind: "recent", days: 30 }, TODAY)).length, 0);
});

test("range helpers: labels, month grid, heat, summary, validation", () => {
  assert.equal(rangeLabel({ kind: "recent", days: 30 }, 2026), "30d");
  assert.equal(rangeLabel({ kind: "all" }, 2026), "All");
  assert.equal(rangeLabel({ kind: "custom", from: "2026-09-15", to: "2026-09-01" }, 2026), "Sep 1 – 15");
  assert.equal(rangeLabel({ kind: "custom", from: "2026-08-28", to: "2026-09-03" }, 2026), "Aug 28 – Sep 3");
  assert.equal(rangeLabel({ kind: "custom", from: "2026-09-03", to: "2026-09-03" }, 2026), "Sep 3");
  const grid = monthGrid(2026, 9);
  assert.equal(grid.length, 42);
  assert.equal(grid[0], "2026-08-30"); // Sep 1 2026 is a Tuesday
  assert.equal(grid[2], "2026-09-01");
  assert.equal(heatLevel(0, 100), 0);
  assert.equal(heatLevel(1, 100), 1);
  assert.equal(heatLevel(100, 100), 4);
  assert.deepEqual(summarizeDays(INDEX.days.slice(2, 4)), { activeDays: 2, spanDays: 21, messages: 8, prompts: 4, threads: 2 });
  assert.ok(isTimelineRange({ kind: "recent", days: 7 }));
  assert.ok(isTimelineRange({ kind: "custom", from: "2026-09-01", to: "2026-09-02" }));
  assert.ok(!isTimelineRange({ kind: "custom", from: "yesterday", to: "2026-09-02" }));
  assert.ok(!isTimelineRange({ kind: "recent", days: 0 }));
  assert.ok(!isTimelineRange(undefined));
});

test("baseMarkPositions: weighted slots inside the padding", () => {
  const marks = buildTimelineMarks(INDEX, TODAY);
  const pos = baseMarkPositions(marks, 112, 6);
  assert.equal(pos.length, marks.length);
  assert.ok(pos[0] > 6 && pos[pos.length - 1] < 106);
  const unit = 100 / marks.reduce((sum, m) => sum + m.weight, 0);
  assert.ok(Math.abs(pos[1] - pos[0] - unit * 0.75) < 1e-9, "divider is half a conversation slot");
  assert.ok(Math.abs(pos[7] - pos[6] - unit * 0.55) < 1e-9, "gap slot is 0.6");
});

test("visibleMarkRange maps the visible time span to overlapping conversations", () => {
  const marks = buildTimelineMarks(INDEX, TODAY);
  const at = (date: string, minutes = 0) => day(date).first_ts + minutes * 60;
  assert.deepEqual(visibleMarkRange(marks, at("2026-08-31"), at("2026-09-02")), [3, 5]);
  assert.deepEqual(visibleMarkRange(marks, at("2026-09-20", 10), at("2026-09-20", 10.5)), [9, 9]);
  assert.deepEqual(visibleMarkRange(marks, at("2026-09-20"), at("2026-09-20", 10)), [8, 9]);
  assert.equal(visibleMarkRange(marks, at("2026-09-20", 5), at("2026-09-20", 6)), null);
  assert.equal(visibleMarkRange(marks, null, null), null);
});
