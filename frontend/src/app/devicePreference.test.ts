import assert from "node:assert/strict";
import test, { beforeEach } from "node:test";
import { choiceFormat, readDevicePreference, switchFormat, writeDevicePreference } from "./devicePreference";
import { DEVICE_PREF_KEYS } from "@/lib/prefKeys";

let saved = new Map<string, string>();
let blocked = false;
Object.defineProperty(globalThis, "localStorage", {
  configurable: true,
  get() {
    if (blocked) throw new Error("storage is blocked");
    return {
      getItem: (key: string) => saved.get(key) ?? null,
      setItem: (key: string, value: string) => { saved.set(key, value); },
      removeItem: (key: string) => { saved.delete(key); },
    };
  },
});
beforeEach(() => { saved = new Map(); blocked = false; });

test("a browser setting is saved, read back and forgotten", () => {
  assert.equal(readDevicePreference(DEVICE_PREF_KEYS.chatWidth), null);
  writeDevicePreference(DEVICE_PREF_KEYS.chatWidth, "900");
  assert.equal(readDevicePreference(DEVICE_PREF_KEYS.chatWidth), "900");
  writeDevicePreference(DEVICE_PREF_KEYS.chatWidth, null);
  assert.equal(saved.size, 0);
});

test("a browser that blocks storage reads as nothing saved and never throws", () => {
  blocked = true;
  writeDevicePreference(DEVICE_PREF_KEYS.chatWidth, "900");
  assert.equal(readDevicePreference(DEVICE_PREF_KEYS.chatWidth), null);
});

test("switches and choices read their saved words and fall back on anything else", () => {
  const onOff = switchFormat("1", "0", true);
  assert.deepEqual(["1", "0", null, "yes"].map(onOff.read), [true, false, true, true]);
  assert.deepEqual([onOff.write(true), onOff.write(false)], ["1", "0"]);
  const size = choiceFormat(["small", "large"], "small");
  assert.deepEqual(["large", "small", null, "huge"].map(size.read), ["large", "small", "small", "small"]);
});
