import assert from "node:assert/strict";
import { test } from "node:test";
import { subtitleWindowStart, subtitleWords } from "./AvatarSubtitles";

test("subtitle words drop markdown the voice doesn't read", () => {
  assert.deepEqual(
    subtitleWords("## Plan\n- **Dentist** at [nine](https://example.com), `then` lunch\n```\ncode\n```\ndone"),
    ["Plan", "Dentist", "at", "nine,", "then", "lunch", "done"],
  );
});

test("long replies page in fixed windows around the next word", () => {
  assert.equal(subtitleWindowStart(0, 50), 0);
  assert.equal(subtitleWindowStart(21, 50), 0);
  assert.equal(subtitleWindowStart(22, 50), 22);
  // Fully spoken: stay on the last window instead of an empty one.
  assert.equal(subtitleWindowStart(44, 44), 22);
});
