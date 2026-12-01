import assert from "node:assert/strict";
import { test } from "node:test";
import { formatCompactContext, formatTurnElapsed } from "./composerStatusFormat";

test("mobile context stays within the recovered button width", () => {
  const cases: Array<[number, string]> = [[0, "0"], [999, "999"], [1000, "1k"], [105300, "105k"], [999499, "999k"], [999500, "1.00M"], [1048576, "1.05M"], [10000000, "10M"]];
  for (const [tokens, expected] of cases) {
    assert.equal(formatCompactContext(tokens), expected);
    assert.ok(formatCompactContext(tokens).length <= 5);
  }
});

test("elapsed timer retains desktop seconds and uses compact hours on mobile", () => {
  for (const [ms, full, compact] of [
    [-1000, "0:00", "0:00"],
    [2093000, "34:53", "34:53"],
    [3599000, "59:59", "59:59"],
    [3600000, "1:00:00", "1h00m"],
    [3765000, "1:02:45", "1h02m"],
    [360000000, "100:00:00", "100h"],
  ] as const) {
    assert.equal(formatTurnElapsed(ms), full);
    assert.equal(formatTurnElapsed(ms, true), compact);
  }
});
