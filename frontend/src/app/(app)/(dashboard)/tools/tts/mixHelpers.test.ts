import assert from "node:assert/strict";
import test from "node:test";

import { mixId, mixSlug, mixWeights, rebalance, toPercents, withoutVoice } from "./mixHelpers";

test("slugs a mix name", () => {
  assert.equal(mixSlug("  Warm  Narrator #2 "), "warm-narrator-2");
});

test("normalises shares into weights keyed by path", () => {
  const paths: Record<string, string> = { a: "x/a.wav", b: "x/b.wav" };
  assert.deepEqual(
    mixWeights([{ voiceId: "a", share: 60 }, { voiceId: "b", share: 20 }], (id) => paths[id]),
    [{ path: "x/a.wav", weight: 0.75 }, { path: "x/b.wav", weight: 0.25 }],
  );
});


test("percents always sum to 100", () => {
  assert.deepEqual(toPercents([1, 1, 1]), [34, 33, 33]);
  assert.deepEqual(toPercents([0.7, 0.3]), [70, 30]);
});

test("rebalance keeps the other two voices' ratio from the drag start", () => {
  assert.deepEqual(rebalance([50, 50], 0, 70), [70, 30]);
  assert.deepEqual(rebalance([40, 40, 20], 0, 60, [40, 40, 20]), [60, 27, 13]);
  assert.deepEqual(rebalance([50, 50], 1, 100), [1, 99]);
});

test("mix ids never collide", () => {
  assert.equal(mixId("Warm Narrator", new Set()), "mix-warm-narrator");
  assert.equal(mixId("Warm Narrator", new Set(["mix-warm-narrator"])), "mix-warm-narrator-2");
});

test("a deleted voice's slot goes to the first stand-in not already in the mix", () => {
  const draft = { id: "", name: "", parts: [{ voiceId: "a", share: 60 }, { voiceId: "b", share: 40 }], speed: 1 };
  assert.deepEqual(withoutVoice(draft, "b", ["a", "b", "c"]).parts, [{ voiceId: "a", share: 60 }, { voiceId: "c", share: 40 }]);
  assert.equal(withoutVoice(draft, "z", ["c"]), draft);
});
