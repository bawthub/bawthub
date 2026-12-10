import assert from "node:assert/strict";
import test from "node:test";
import { chimeOutput } from "./soundMode";
import { HAPTICS } from "./earcons";

test("chimes follow the phone's sound mode", () => {
  // Browser or an older app: nothing known, chimes stay sounds.
  assert.equal(chimeOutput(null), "sound");
  assert.equal(chimeOutput({ ringer: "normal", privateOutput: false }), "sound");
  assert.equal(chimeOutput({ ringer: "vibrate", privateOutput: false }), "haptic");
  assert.equal(chimeOutput({ ringer: "silent", privateOutput: false }), "none");
});

test("earbuds, a car or a headset keep chimes as sounds in any mode", () => {
  assert.equal(chimeOutput({ ringer: "vibrate", privateOutput: true }), "sound");
  assert.equal(chimeOutput({ ringer: "silent", privateOutput: true }), "sound");
});

test("every chime has a short vibration that starts at once", () => {
  for (const pattern of Object.values(HAPTICS)) {
    assert.equal(pattern[0], 0);
    assert.ok(pattern.length % 2 === 0 && pattern.every((ms) => ms >= 0 && ms <= 1000));
  }
});
