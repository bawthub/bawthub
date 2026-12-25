import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  assignPaneKeys,
  NO_PANE_KEYS,
  assignMain,
  BOT_RAIL_RESERVE_PX,
  effectiveLayout,
  maxColumnPanes,
  maxPanesFor,
  MIN_PANE_PX,
  SPLIT_COLUMNS_MIN_WIDTH,
  migrateSplitState,
  moveDivider,
  normalizeSizes,
  resolvePanes,
  splitHeightAfterResize,
  sizesFromLegacyRatio,
  toggleExtraPane,
} from "./splitPanes";

const valid = (s: string) => ["a", "b", "c", "d", "e"].includes(s);
const base = { urlBot: "a", pinnedBot: null, extraPanes: [] as string[], isValid: valid, maxPanes: 4 };

test("panes: URL bot first, then extras; deduped and invalid dropped", () => {
  assert.deepEqual(resolvePanes({ ...base, extraPanes: ["b", "a", "zz", "c", "b"] }), ["a", "b", "c"]);
});

test("panes: pinned bot leads, URL bot follows, then extras", () => {
  assert.deepEqual(resolvePanes({ ...base, pinnedBot: "c", extraPanes: ["b"] }), ["c", "a", "b"]);
  assert.deepEqual(resolvePanes({ ...base, urlBot: "c", pinnedBot: "c" }), ["c"]);
});

test("panes: trimmed to room; a single pane keeps the URL bot rather than a hidden pin", () => {
  assert.deepEqual(resolvePanes({ ...base, extraPanes: ["b", "c", "d", "e"], maxPanes: 2 }), ["a", "b"]);
  assert.deepEqual(resolvePanes({ ...base, pinnedBot: "c", extraPanes: ["b", "c"], maxPanes: 1 }), ["a"]);
});

test("room: pane minimums bound the count, capped at 4", () => {
  assert.equal(maxPanesFor(1100, "columns"), 3);
  assert.equal(maxPanesFor(2560, "columns"), 4);
  assert.equal(maxPanesFor(500, "rows"), 2);
  assert.equal(maxPanesFor(200, "rows"), 1);
});

test("rail add/remove toggles an extra pane", () => {
  assert.deepEqual(toggleExtraPane(["b"], "c"), ["b", "c"]);
  assert.deepEqual(toggleExtraPane(["b", "c"], "b"), ["c"]);
});

test("Main swaps with an existing pane or moves the current main into the split", () => {
  assert.deepEqual(assignMain(["b", "c"], "a", "c"), ["b", "a"]);
  assert.deepEqual(assignMain(["b"], "a", "d"), ["a", "b"]);
  assert.deepEqual(assignMain([], null, "d"), []);
});

test("sizes: stored arrays are normalized; bad input falls back to equal", () => {
  assert.deepEqual(normalizeSizes([1, 1], 2), [50, 50]);
  assert.deepEqual(normalizeSizes([50, 50], 3).map(Math.round), [33, 33, 33]);
  assert.deepEqual(normalizeSizes("x", 2), [50, 50]);
});

test("dividers move only their neighbours and respect the minimum", () => {
  assert.deepEqual(moveDivider([40, 30, 30], 1, 80, 20), [40, 40, 20]);
  assert.deepEqual(moveDivider([40, 30, 30], 0, 60, 20), [50, 20, 30]);
});

test("legacy rightBot and ratio migrate into the first extra pane", () => {
  assert.deepEqual(migrateSplitState({ rightBot: "b", pinnedBot: null }, 0), { pinnedBot: null, extraPanes: ["b"], orientation: "columns" });
  assert.deepEqual(migrateSplitState({ rightBot: null }, 0), { extraPanes: [], orientation: "columns" });
  assert.deepEqual(sizesFromLegacyRatio("62"), [62, 38]);
  assert.equal(sizesFromLegacyRatio(null), null);
});

test("a remembered rows layout falls back to columns when two rows don't fit", () => {
  // 1200x550 window: rows would hold one pane, so the split stays as columns.
  assert.deepEqual(effectiveLayout("rows", 1200, 430), { orientation: "columns", maxPanes: 3, canSwitch: false });
  assert.deepEqual(effectiveLayout("columns", 1200, 430), { orientation: "columns", maxPanes: 3, canSwitch: false });
  assert.deepEqual(effectiveLayout("rows", 1200, 900), { orientation: "rows", maxPanes: 4, canSwitch: true });
  assert.deepEqual(effectiveLayout("columns", 1200, 900), { orientation: "columns", maxPanes: 3, canSwitch: true });
});

test("columns open once two minimum panes fit beside the bot rail (unfolded Fold)", () => {
  assert.equal(SPLIT_COLUMNS_MIN_WIDTH, 2 * MIN_PANE_PX.columns + BOT_RAIL_RESERVE_PX);
  assert.equal(maxColumnPanes(SPLIT_COLUMNS_MIN_WIDTH - 1), 1);
  assert.equal(maxColumnPanes(SPLIT_COLUMNS_MIN_WIDTH), 2);
  // Fold inner screen, portrait-ish and landscape: both orientations offered.
  for (const [width, height] of [[884, 900], [999, 700]] as const) {
    assert.deepEqual(effectiveLayout("columns", width, height), { orientation: "columns", maxPanes: 2, canSwitch: true });
    assert.deepEqual(effectiveLayout("rows", width, height), { orientation: "rows", maxPanes: Math.min(4, Math.floor(height / 220)), canSwitch: true });
  }
  // Phones and the Fold cover screen stay rows-only.
  for (const width of [344, 390]) assert.equal(maxColumnPanes(width), 1);
  // Desktop pane counts are unchanged.
  assert.equal(maxColumnPanes(1000), 2);
  assert.equal(maxColumnPanes(1440), 4);
});

test("narrow windows support explicit rows, without enabling narrow columns", () => {
  for (const width of [390, 780]) {
    const rows = effectiveLayout("rows", width, 900);
    assert.deepEqual(rows, { orientation: "rows", maxPanes: 4, canSwitch: false });
    assert.deepEqual(resolvePanes({ ...base, extraPanes: ["b"], maxPanes: rows.maxPanes }), ["a", "b"]);
    assert.deepEqual(effectiveLayout("columns", width, 900), { orientation: "columns", maxPanes: 1, canSwitch: true });
    assert.deepEqual(effectiveLayout("rows", width, 430), { orientation: "rows", maxPanes: 1, canSwitch: false });
  }
  assert.deepEqual(effectiveLayout("columns", 1000, 900), { orientation: "columns", maxPanes: 2, canSwitch: true });
});

test("resizing hides panes without discarding the explicit rows preference or extras", () => {
  const saved = { ...base, pinnedBot: "c", extraPanes: ["b", "d"] };
  for (const width of [1440, 780, 390, 1440]) {
    assert.deepEqual(resolvePanes({ ...saved, maxPanes: effectiveLayout("rows", width, 700).maxPanes }), ["c", "a", "b"]);
  }
  assert.deepEqual(resolvePanes({ ...saved, maxPanes: effectiveLayout("rows", 390, 300).maxPanes }), ["a"]);
  assert.deepEqual(resolvePanes({ ...saved, maxPanes: effectiveLayout("rows", 390, 700).maxPanes }), ["c", "a", "b"]);
});

test("a resizes-content keyboard preserves stacked panes while composing", () => {
  // Inner height falls from 680 to 380; the shared chrome allowance is 120.
  const open = splitHeightAfterResize(560, 260, true);
  assert.equal(open, 560);
  assert.equal(effectiveLayout("rows", 390, open).maxPanes, 2);
  assert.deepEqual(resolvePanes({ ...base, extraPanes: ["b"], maxPanes: effectiveLayout("rows", 390, open).maxPanes }), ["a", "b"]);
  assert.equal(splitHeightAfterResize(open, 560, true), 560);
  // A real short-window resize after editing may collapse, without data loss.
  assert.equal(splitHeightAfterResize(open, 260, false), 260);
  assert.equal(effectiveLayout("rows", 390, 260).maxPanes, 1);
});

test("the nav dock retargets when the last pane changes", () => {
  const src = readFileSync(new URL("./WorkspaceSplitLayout.tsx", import.meta.url), "utf8");
  assert.match(src, /targetKey: `[^`]*\$\{chats\.join\(","\)\}`/);
  const dock = readFileSync(new URL("./useRoutePaneNavDock.ts", import.meta.url), "utf8");
  assert.match(dock, /\[active, isDragging, owner, routePaneRef, targetKey\]/);
});

test("pane keys: a bot keeps its own, a new one takes over the pane the URL bot left", () => {
  const start = assignPaneKeys(NO_PANE_KEYS, ["7", "3"], "7");
  assert.equal(assignPaneKeys(start, ["7", "3"], "7"), start, "nothing changed");
  const moved = assignPaneKeys(start, ["3", "7", "b"], "7");
  assert.equal(moved.byBot["7"], start.byBot["7"]);
  assert.equal(moved.byBot["3"], start.byBot["3"]);
  assert.equal(new Set(Object.values(moved.byBot)).size, 3);
  const switched = assignPaneKeys(start, ["c", "3"], "c");
  assert.equal(switched.byBot.c, start.byBot["7"]);
  assert.equal(assignPaneKeys(start, ["3"], "3").byBot["3"], start.byBot["3"], "a bot with a pane doesn't take another");
});
