import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { steadyOrder, workingForward } from "./useSteadyOrder";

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

describe("workingForward", () => {
  const move = (keys: string, working: string, started: string, pinned = "") =>
    workingForward([...keys], new Set(working), [...started], [...pinned]).join("");

  it("puts a starting row behind the pins and the rows already working", () => {
    assert.equal(move("pabcd", "ad", "d", "p"), "padbc");
  });

  it("a finished row gives way to one that starts", () => {
    assert.equal(move("abcd", "bd", "d"), "bdac");
  });

  it("changes nothing when no idle row is ahead, or a pinned row starts", () => {
    assert.equal(move("abc", "ac", "a"), "abc");
    assert.equal(move("pab", "p", "p", "p"), "pab");
  });
});
