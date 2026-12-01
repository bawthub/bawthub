import assert from "node:assert/strict";
import test from "node:test";
import {
  DEFAULT_RELAY_GRID,
  RELAY_GRID_LIMITS,
  RELAY_ROW_MIN_HEIGHT,
  clampRelayGrid,
  loadRelayGrid,
  readRelaySort,
  relayGridCapacity,
  relayGridFromLegacyCount,
  relayGridLayout,
  sortRelayEntries,
} from "./relayGrid";

const entry = (botId: string, timestamp: number, status: "working" | "done" = "done") => ({ botId, timestamp, status });

// Ten eligible bots; bot_d is mid-turn and the oldest, the old streaming-first sort's victim.
const TEN = [
  entry("bot_a", 900), entry("bot_b", 800), entry("bot_c", 700), entry("bot_d", 100, "working"), entry("bot_e", 600),
  entry("bot_f", 500), entry("bot_g", 400), entry("bot_h", 300), entry("bot_i", 200), entry("bot_j", 150),
];

/** The page's pipeline: filter, sort, then capacity. */
const visible = (entries: typeof TEN, keep: (e: (typeof TEN)[number]) => boolean, dims = { cols: 5, rows: 2 }, bar: string[] = []) =>
  sortRelayEntries(entries.filter(keep), "modified", bar).slice(0, relayGridCapacity(dims)).map((e) => e.botId);

test("5 × 2 shows all ten eligible bots", () => {
  assert.equal(relayGridCapacity({ cols: 5, rows: 2 }), 10);
  assert.deepEqual(new Set(visible(TEN, () => true)), new Set(TEN.map((e) => e.botId)));
});

test("a status filter changes who is eligible, never past capacity", () => {
  const many = [...TEN, entry("bot_k", 50), entry("bot_l", 40)];
  assert.equal(visible(many, () => true).length, 10);
  assert.deepEqual(visible(many, (e) => e.status === "done").length, 10);
  assert.ok(!visible(many, (e) => e.status === "done").includes("bot_d"));
  assert.deepEqual(visible(many, (e) => e.status === "working"), ["bot_d"]);
});

test("Modified is newest first with a slug tie-break and no streaming-first group", () => {
  const sorted = sortRelayEntries([entry("bot_b", 5), entry("bot_d", 1, "working"), entry("bot_a", 5)], "modified", []);
  assert.deepEqual(sorted.map((e) => e.botId), ["bot_a", "bot_b", "bot_d"]);
});

test("Bot bar order follows the bar; bots not on it follow by Modified and none are lost", () => {
  const bar = ["bot_j", "bot_d", "bot_a"];
  const sorted = sortRelayEntries(TEN, "botbar", bar).map((e) => e.botId);
  assert.deepEqual(sorted.slice(0, 3), bar);
  assert.deepEqual(sorted.slice(3), ["bot_b", "bot_c", "bot_e", "bot_f", "bot_g", "bot_h", "bot_i"]);
  assert.equal(sorted.length, TEN.length);
  // An empty saved order falls back to the bot list order the bar draws.
  assert.deepEqual(sortRelayEntries(TEN, "botbar", []).map((e) => e.botId), sortRelayEntries(TEN, "modified", []).map((e) => e.botId));
});

test("sort is read back from storage, defaulting to Modified", () => {
  assert.equal(readRelaySort("botbar"), "botbar");
  assert.equal(readRelaySort("modified"), "modified");
  assert.equal(readRelaySort(null), "modified");
  assert.equal(readRelaySort("streaming"), "modified");
});

test("dims clamp to readable bounds", () => {
  assert.deepEqual(clampRelayGrid({ cols: 0, rows: 99 }), { cols: RELAY_GRID_LIMITS.cols.min, rows: RELAY_GRID_LIMITS.rows.max });
  assert.deepEqual(clampRelayGrid({ cols: "4", rows: 2.6 }), { cols: 4, rows: 3 });
  assert.deepEqual(clampRelayGrid({ cols: "x" }), DEFAULT_RELAY_GRID);
});

test("saved dims persist and win over the legacy count", () => {
  assert.deepEqual(loadRelayGrid(JSON.stringify({ cols: 4, rows: 3 }), "9"), { dims: { cols: 4, rows: 3 }, migrated: false });
  assert.deepEqual(loadRelayGrid("{bad json", null), { dims: DEFAULT_RELAY_GRID, migrated: false });
  assert.deepEqual(loadRelayGrid(null, null), { dims: DEFAULT_RELAY_GRID, migrated: false });
});

test("the old Show 9 becomes 5 × 2, ten slots, and is saved as dims", () => {
  assert.deepEqual(loadRelayGrid(null, "9"), { dims: { cols: 5, rows: 2 }, migrated: true });
});

test("every old Show choice migrates inside the limits without losing a slot", () => {
  for (const n of [2, 4, 6, 9, 12, 16, 20, 24]) {
    const dims = relayGridFromLegacyCount(n);
    assert.ok(relayGridCapacity(dims) >= n, `Show ${n} → ${dims.cols}×${dims.rows}`);
    assert.deepEqual(clampRelayGrid(dims), dims);
  }
  assert.deepEqual(relayGridFromLegacyCount(6), { cols: 3, rows: 2 });
  assert.deepEqual(relayGridFromLegacyCount(1), { cols: 1, rows: 1 });
});

test("a wide wall draws the chosen shape when it fits", () => {
  assert.deepEqual(relayGridLayout({ cols: 5, rows: 2 }, { isWide: true, width: 1540, height: 700, gap: 12 }), { cols: 5, rows: 2, capacity: 10, rowMinPx: RELAY_ROW_MIN_HEIGHT });
});

test("a short wall keeps readable rows and scrolls even when the columns fit", () => {
  // Codex r1 (1280×720, 3×4): four rows in ~600px were 140px each and the cards overlapped.
  const p = relayGridLayout({ cols: 3, rows: 4 }, { isWide: true, width: 1256, height: 600, gap: 12 });
  assert.deepEqual(p, { cols: 3, rows: 4, capacity: 12, rowMinPx: RELAY_ROW_MIN_HEIGHT });
  assert.ok(p.rows * p.rowMinPx + (p.rows - 1) * 12 > 600, "the rows overflow the wall, so it scrolls");
});

test("a narrow wall drops columns but keeps every slot, adding rows at the chosen row height", () => {
  // 700px tall at 2 rows → 344px rows; the reflowed wall scrolls instead of squeezing.
  assert.deepEqual(relayGridLayout({ cols: 5, rows: 2 }, { isWide: true, width: 900, height: 700, gap: 12 }), { cols: 3, rows: 4, capacity: 10, rowMinPx: 344 });
  assert.deepEqual(relayGridLayout({ cols: 2, rows: 4 }, { isWide: true, width: 200, height: 600, gap: 12 }), { cols: 1, rows: 8, capacity: 8, rowMinPx: RELAY_ROW_MIN_HEIGHT });
});

test("a phone shows two stacked cards and leaves the desktop dims alone", () => {
  const dims = { cols: 5, rows: 2 };
  assert.deepEqual(relayGridLayout(dims, { isWide: false, width: 390, height: 600, gap: 12 }), { cols: 1, rows: 2, capacity: 2, rowMinPx: 0 });
  assert.deepEqual(dims, { cols: 5, rows: 2 });
});
