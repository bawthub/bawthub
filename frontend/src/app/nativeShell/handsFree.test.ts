import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { decodeNativeFrame, ECHO_TAIL_MS, micGated } from "./handsFree";

describe("hands-free mic gate", () => {
  it("is closed while the bot speaks", () => {
    assert.equal(micGated(true, 0, 10_000), true);
  });

  it("stays closed for the echo tail after the bot's audio stops", () => {
    assert.equal(micGated(false, 10_000, 10_000 + ECHO_TAIL_MS - 1), true);
    assert.equal(micGated(false, 10_000, 10_000 + ECHO_TAIL_MS), false);
  });
});

describe("decodeNativeFrame", () => {
  const encode = (samples: number[]) => {
    const bytes = new Uint8Array(new Int16Array(samples).buffer);
    return btoa(String.fromCharCode(...bytes));
  };

  it("converts int16 to float at the same rate", () => {
    assert.deepEqual(Array.from(decodeNativeFrame(encode([0, 16384, -32768]), 24000)), [0, 0.5, -1]);
  });

  it("upsamples 24 kHz to 48 kHz by interpolation", () => {
    const out = decodeNativeFrame(encode([0, 16384]), 48000);
    assert.equal(out.length, 4);
    assert.ok(Math.abs(out[1] - 0.25) < 1e-6);
  });
});
