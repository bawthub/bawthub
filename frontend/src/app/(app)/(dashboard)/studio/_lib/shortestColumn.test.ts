import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { placeTiles } from "./shortestColumn";

describe("Studio's gallery columns", () => {
  const mixed = [300, 120, 500, 80, 200, 200, 90, 400];

  it("puts the newest across the top row, then fills the shortest column", () => {
    const { spots, height } = placeTiles(mixed, 4, 10);
    assert.deepEqual(spots.slice(0, 4), [0, 1, 2, 3].map((column) => ({ column, top: 0 })));
    assert.deepEqual(spots.slice(4, 6), [{ column: 3, top: 90 }, { column: 1, top: 130 }]);
    assert.equal(height, 720);
  });

  it("moves nothing when more are added", () => {
    for (const columns of [2, 3, 4]) {
      const before = placeTiles(mixed, columns, 12).spots;
      assert.deepEqual(placeTiles([...mixed, 250, 60, 700], columns, 12).spots.slice(0, mixed.length), before);
    }
  });

  it("handles an empty gallery", () => {
    assert.deepEqual(placeTiles([], 3, 12), { spots: [], height: 0 });
  });
});
