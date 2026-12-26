import assert from "node:assert/strict";
import test from "node:test";
import {
  isDefaultSpot,
  readFloatingReasoningGeometry,
  writeFloatingReasoningGeometry,
} from "./floatingReasoningGeometry";

const fallback = { x: 200, y: 64, width: 900, height: 200 };

test("a saved default spot is not the user's, with or without the jobs row", () => {
  assert.equal(isDefaultSpot(fallback, fallback), true);
  assert.equal(isDefaultSpot({ ...fallback, y: 100 }, fallback), true);
  assert.equal(isDefaultSpot(fallback, { ...fallback, y: 100 }), true);
});

test("an older default save made at another browser width is not the user's", () => {
  const savedAt1440 = { x: 189.5, y: 93, width: 1048, height: 200 };
  const defaultAt1600 = { x: 269.5, y: 57, width: 1048, height: 200 };
  assert.equal(isDefaultSpot(savedAt1440, defaultAt1600), true);
  assert.equal(isDefaultSpot({ ...savedAt1440, width: 700 }, defaultAt1600), true);
});

test("a spot saved by a move or resize is always the user's", () => {
  assert.equal(isDefaultSpot({ ...fallback, placed: true }, fallback), false);
  assert.equal(isDefaultSpot({ ...fallback, x: 240, placed: true }, fallback), false);
});

test("saving marks the spot as the user's", () => {
  const saved = new Map<string, string>();
  const localStorage = {
    getItem: (key: string) => saved.get(key) ?? null,
    setItem: (key: string, value: string) => void saved.set(key, value),
  };
  const before = Object.getOwnPropertyDescriptor(globalThis, "window");
  Object.defineProperty(globalThis, "window", { value: { localStorage }, configurable: true });
  try {
    writeFloatingReasoningGeometry("sample", fallback);
    assert.deepEqual(readFloatingReasoningGeometry("sample"), { ...fallback, placed: true });
  } finally {
    if (before) Object.defineProperty(globalThis, "window", before);
    else Reflect.deleteProperty(globalThis, "window");
  }
});

test("an older save at another height on screen or size is the user's", () => {
  assert.equal(isDefaultSpot({ ...fallback, y: 80 }, fallback), false);
  assert.equal(isDefaultSpot({ ...fallback, height: 320 }, fallback), false);
});
