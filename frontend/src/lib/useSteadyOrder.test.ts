import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { steadyOrder } from "./useSteadyOrder";

const id = (s: string) => s;

describe("steadyOrder", () => {
  it("passes the sorted order through before an order is kept", () => {
    assert.deepEqual(steadyOrder(["b", "a"], id, null), ["b", "a"]);
  });

  it("keeps the kept order when the live sort reshuffles", () => {
    assert.deepEqual(steadyOrder(["c", "a", "b"], id, ["a", "b", "c"]), ["a", "b", "c"]);
  });

  it("drops rows that left and appends new rows in sorted order", () => {
    assert.deepEqual(steadyOrder(["d", "c", "a"], id, ["a", "b", "c"]), ["a", "c", "d"]);
  });
});
