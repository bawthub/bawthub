import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { BARGE_IN_HOLD_MS, bargeInStep, decodeNativeFrame, ECHO_TAIL_MS, micGated, newBargeInState, phoneMicOn, savePhoneMic } from "./handsFree";

describe("which mic a call uses", () => {
  it("is the phone mic by default on iPhone only, and a pick wins", (t) => {
    const saved = new Map<string, string>();
    const before = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
    Object.defineProperty(globalThis, "localStorage", {
      configurable: true,
      value: { getItem: (k: string) => saved.get(k) ?? null, setItem: (k: string, v: string) => { saved.set(k, v); } },
    });
    t.after(() => {
      if (before) Object.defineProperty(globalThis, "localStorage", before);
      else Reflect.deleteProperty(globalThis, "localStorage");
    });
    const [ios, android] = [{ platform: "ios" }, { platform: "android" }];
    assert.deepEqual([phoneMicOn(ios), phoneMicOn(android), phoneMicOn(null)], [true, false, false]);
    savePhoneMic(false);
    assert.equal(phoneMicOn(ios), false);
    savePhoneMic(true);
    assert.equal(phoneMicOn(android), true);
  });
});

describe("hands-free mic gate", () => {
  it("is closed while the bot speaks", () => {
    assert.equal(micGated(true, 0, 10_000), true);
  });

  it("stays closed for the echo tail after the bot's audio stops", () => {
    assert.equal(micGated(false, 10_000, 10_000 + ECHO_TAIL_MS - 1), true);
    assert.equal(micGated(false, 10_000, 10_000 + ECHO_TAIL_MS), false);
  });
});

describe("hands-free barge-in (TASK-3668)", () => {
  const learnEcho = (echo: number) => {
    const s = newBargeInState();
    for (let t = 20; t <= 2000; t += 20) assert.equal(bargeInStep(s, echo, 0.5, t), false);
    return s;
  };

  it("stays shut on the bot's own echo", () => {
    const s = learnEcho(0.05);
    for (let t = 2020; t <= 4000; t += 20) assert.equal(bargeInStep(s, 0.06, 0.5, t), false);
  });

  it("opens on sustained speech well above the echo and holds after it", () => {
    const s = learnEcho(0.02);
    let t = 2000;
    let opened = false;
    for (; t <= 2400; t += 20) opened = bargeInStep(s, 0.3, 0.5, t);
    assert.equal(opened, true);
    assert.equal(bargeInStep(s, 0.02, 0.5, t + BARGE_IN_HOLD_MS - 300), true);
    assert.equal(bargeInStep(s, 0.02, 0.5, t + BARGE_IN_HOLD_MS + 100), false);
  });

  it("ignores a short spike", () => {
    const s = learnEcho(0.02);
    assert.equal(bargeInStep(s, 0.4, 0.5, 2020), false);
    assert.equal(bargeInStep(s, 0.02, 0.5, 2040), false);
    assert.equal(bargeInStep(s, 0.4, 0.5, 2060), false);
  });

  it("does not open before any echo is learned", () => {
    const s = newBargeInState();
    for (let t = 20; t <= 400; t += 20) assert.equal(bargeInStep(s, 0.3, 0, t), false);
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
