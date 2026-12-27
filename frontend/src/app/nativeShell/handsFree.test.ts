import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { BARGE_IN_HOLD_MS, bargeInStep, decodeNativeFrame, ECHO_TAIL_MS, handsFreeForThisCall, heldTalk, heldToSend, micGated, newBargeInState, phoneMicOn, routeCancelsEcho, savePhoneMic } from "./handsFree";
import { resetShellInfoForTests } from "@/lib/nativeShell";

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

  it("is the app's own in a phone call, whatever was picked", async (t) => {
    const before = Object.getOwnPropertyDescriptor(globalThis, "window");
    t.after(() => {
      resetShellInfoForTests();
      if (before) Object.defineProperty(globalThis, "window", before); else Reflect.deleteProperty(globalThis, "window");
    });
    for (const [capabilities, own] of [[["handsFree"], false], [["handsFree", "systemCall"], true]] as const) {
      resetShellInfoForTests();
      Object.defineProperty(globalThis, "window", { configurable: true, value: {
        localStorage: { getItem: () => "off" },
        Capacitor: { nativePromise: async () => ({ platform: "ios", capabilities }), addListener: () => ({ remove() {} }) },
      } });
      assert.equal(await handsFreeForThisCall(), own);
    }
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

describe("a headset that cancels its own echo (TASK-4338)", () => {
  const bluetooth = (id: string) => ({ id, type: "bluetooth" });
  it("needs no gate on an iPhone's Bluetooth call link", () => {
    assert.equal(routeCancelsEcho("ios", bluetooth("AA:BB:CC:DD:EE:FF-tsco")), true);
  });

  it("keeps the gate everywhere the phone's own mic can hear the bot", () => {
    assert.equal(routeCancelsEcho("ios", bluetooth("AA:BB:CC:DD:EE:FF-tacl")), false);
    assert.equal(routeCancelsEcho("ios", { id: "speaker", type: "speaker" }), false);
    assert.equal(routeCancelsEcho("ios", { id: "x", type: "wired" }), false);
    assert.equal(routeCancelsEcho("android", bluetooth("x")), false);
    assert.equal(routeCancelsEcho("ios", null), false);
  });
});

describe("hands-free barge-in (TASK-3668)", () => {
  // The bot's speech on an 80 ms mic page: uneven words, a pause every couple of seconds.
  const word = (i: number) => (i < 0 || i % 25 > 20 ? 0 : 0.15 + 0.35 * Math.abs(Math.sin(i * 1.7)));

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

  // Real speech: loud syllables with an 80 ms dip every few pages.
  const speech = [0.45, 0.3, 0.2, 0.03, 0.4, 0.25, 0.04, 0.35, 0.3, 0.02];
  for (const start of [8, 20, 60]) {
    it(`hears natural speech over a reply ${start * 80} ms in (TASK-4338)`, () => {
      const s = newBargeInState();
      let i = 0;
      for (; i < start; i++) assert.equal(bargeInStep(s, 0.015, word(i), i * 80), false);
      let after = -1;
      for (let k = 0; k < 12 && after < 0; k++, i++) if (bargeInStep(s, speech[k % speech.length], word(i), i * 80)) after = k * 80;
      assert.ok(after >= 0 && after <= 500, `opened after ${after} ms`);
    });
  }

  it("doesn't count time the mic wasn't heard as loud (TASK-4338)", () => {
    const s = learnEcho(0.02);
    assert.equal(bargeInStep(s, 0.4, 0.5, 2020), false);
    assert.equal(bargeInStep(s, 0.4, 0.5, 2100), false);
    // Muted, or on a headset, for three seconds.
    assert.equal(bargeInStep(s, 0.4, 0.5, 5100), false);
  });

  it("ignores a short spike", () => {
    const s = learnEcho(0.02);
    assert.equal(bargeInStep(s, 0.4, 0.5, 2020), false);
    assert.equal(bargeInStep(s, 0.02, 0.5, 2040), false);
    assert.equal(bargeInStep(s, 0.4, 0.5, 2060), false);
  });

  // The caller at one level from 2020 to [until], then quiet; what the call log is told.
  const talk = (mic: number, until: number) => {
    const s = learnEcho(0.02);
    const notes = [];
    for (let t = 2020; t <= until + 1000; t += 20) {
      const level = t <= until ? mic : 0.001;
      const wasOpen = t < s.openUntil;
      const open = bargeInStep(s, level, 0.5, t);
      const note = wasOpen ? null : heldTalk(s, level, t, open);
      if (note) notes.push(note);
    }
    return notes;
  };

  it("tells the call log about talking too quiet to open it, once (TASK-4083)", () => {
    const [note, ...more] = talk(0.06, 3020);
    assert.equal(more.length, 0);
    assert.equal(note.opened, false);
    assert.equal(note.heldMs, 1000);
    assert.equal(note.mic, 0.06);
    assert.ok(note.needed > 0.06);
  });

  it("tells the call log how long it held talking that opened it", () => {
    assert.deepEqual(talk(0.3, 3020).map((n) => [n.opened, n.heldMs]), [[true, 200]]);
  });

  it("logs neither a click nor the bot's own echo", () => {
    assert.deepEqual(talk(0.06, 2100), []);
    assert.deepEqual(talk(0.02, 3020), []);
  });

  it("does not open before any echo is learned", () => {
    const s = newBargeInState();
    for (let t = 20; t <= 400; t += 20) assert.equal(bargeInStep(s, 0.3, 0, t), false);
  });

  for (const delay of [0, 1, 3, 5]) {
    it(`stays shut through a whole reply whose echo is as loud as the bot and ${delay * 80} ms late (TASK-3966)`, () => {
      const s = newBargeInState();
      for (let reply = 0; reply < 3; reply++) {
        for (let i = 0; i < 150; i++) {
          const mic = Math.max(0.002, word(i - delay));
          assert.equal(bargeInStep(s, mic, word(i), reply * 60_000 + i * 80), false, `reply ${reply}, page ${i}`);
        }
      }
    });
  }

  it("hears the caller over a cancelled echo", () => {
    const s = newBargeInState();
    let i = 0;
    for (; i < 60; i++) assert.equal(bargeInStep(s, Math.max(0.002, word(i - 3) * 0.05), word(i), i * 80), false);
    let opened = false;
    for (; i < 70; i++) opened = bargeInStep(s, 0.2, word(i), i * 80);
    assert.equal(opened, true);
  });

  // gap: pages of silence the gate still sees (its echo tail), then ms with the gate open and no steps at all.
  for (const [name, silentPages, awayMs] of [["seconds later", 9, 5000], ["right after the last", 9, 0]] as const) {
    it(`stays shut when the volume was turned up between replies, the next one ${name} (TASK-3966)`, () => {
      const s = newBargeInState();
      let now = 0;
      const reply = (echo: number) => {
        for (let i = 0; i < 150; i++, now += 80) {
          const mic = Math.max(0.002, word(i - 3) * echo);
          assert.equal(bargeInStep(s, mic, word(i), now), false, `echo ${echo}, page ${i}`);
        }
        for (let i = 0; i < silentPages; i++, now += 80) assert.equal(bargeInStep(s, 0.002, 0, now), false);
        now += awayMs;
      };
      reply(0.01);
      reply(0.5);
      reply(1);
    });
  }

  it("still hears the caller in a later reply, and in the pause before it", () => {
    const s = newBargeInState();
    let now = 0;
    for (let i = 0; i < 60; i++, now += 80) bargeInStep(s, Math.max(0.002, word(i - 3) * 0.05), word(i), now);
    now += 5000;
    for (let i = 0; i < 20; i++, now += 80) assert.equal(bargeInStep(s, Math.max(0.002, word(i - 3) * 0.05), word(i), now), false);
    let opened = false;
    for (let i = 20; i < 30; i++, now += 80) opened = bargeInStep(s, 0.4, word(i), now);
    assert.equal(opened, true);
    now += 5000;
    for (let i = 0; i < 15; i++, now += 80) bargeInStep(s, Math.max(0.002, word(i - 3) * 0.05), word(i), now);
    for (let i = 0; i < 8; i++, now += 80) opened = bargeInStep(s, 0.2, 0, now);
    assert.equal(opened, true);
  });

  it("does not learn a caller already talking when the reply starts as its echo (TASK-4142)", () => {
    const s = newBargeInState();
    let now = 0;
    for (let i = 0; i < 60; i++, now += 80) bargeInStep(s, Math.max(0.002, word(i - 3) * 0.05), word(i), now);
    for (let i = 0; i < 9; i++, now += 80) bargeInStep(s, 0.4, 0, now);
    now += 5000;
    // Only their voice is heard before the reply's first word.
    for (let i = 0; i < 3; i++, now += 80) bargeInStep(s, 0.4, 0, now);
    let opened = false;
    for (let i = 0; i < 40; i++, now += 80) opened = bargeInStep(s, 0.4, word(i), now); // past the hold
    assert.equal(opened, true);
  });

  it("shuts again within seconds when the volume is turned up", () => {
    const s = newBargeInState();
    let i = 0;
    for (; i < 60; i++) bargeInStep(s, Math.max(0.002, word(i - 2) * 0.1), word(i), i * 80);
    let open = true;
    for (; i < 60 + 250; i++) open = bargeInStep(s, Math.max(0.002, word(i - 2) * 0.5), word(i), i * 80);
    assert.equal(open, false);
  });
});

describe("the held pages when the gate opens (TASK-3966)", () => {
  const held = [{ at: 1000 }, { at: 1200 }, { at: 1450 }];

  it("sends all of them when the caller talks over the bot", () => {
    assert.deepEqual(heldToSend(held, "barge", 1000), held);
  });

  it("leaves out the echo of the last word when the reply is over", () => {
    assert.deepEqual(heldToSend(held, "open", 1000), [{ at: 1450 }]);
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
