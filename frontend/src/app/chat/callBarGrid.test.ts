import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { balancedGrid } from "./callBarGrid";

describe("balancedGrid", () => {
  it("never goes past four across (the wide four-by-two layout), however wide", () => {
    assert.deepEqual(balancedGrid(800, 7), { cols: 4, lastSpan: 2 });
    assert.deepEqual(balancedGrid(800, 8), { cols: 4, lastSpan: 1 });
  });
  it("evens rows out instead of leaving a near-empty last row", () => {
    // 5 fit across 240 px, but 7 lays out 4+3 with the last button filling the gap.
    assert.deepEqual(balancedGrid(240, 7), { cols: 4, lastSpan: 2 });
  });
  it("fills the last row at the narrowest width", () => {
    assert.deepEqual(balancedGrid(100, 7), { cols: 2, lastSpan: 2 });
    assert.deepEqual(balancedGrid(100, 8), { cols: 2, lastSpan: 1 });
  });
  it("handles three across with seven buttons", () => {
    assert.deepEqual(balancedGrid(150, 7), { cols: 3, lastSpan: 3 });
  });
});
