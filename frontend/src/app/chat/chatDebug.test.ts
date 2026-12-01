import assert from "node:assert/strict";
import { afterEach, beforeEach, test } from "node:test";
import { chatTrace } from "./chatDebug";

const store = new Map<string, string>();
const realLog = console.log;
let logged: unknown[][] = [];

beforeEach(() => {
  store.clear();
  logged = [];
  (globalThis as Record<string, unknown>).window = globalThis;
  (globalThis as Record<string, unknown>).localStorage = {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => void store.set(k, v),
    removeItem: (k: string) => void store.delete(k),
  };
  console.log = (...args: unknown[]) => { logged.push(args); };
});

afterEach(() => {
  console.log = realLog;
  delete (globalThis as Record<string, unknown>).localStorage;
  delete (globalThis as Record<string, unknown>).window;
});

test("chatTrace stays silent during normal use", () => {
  chatTrace("[ChatUI] Resume check:", "x");
  assert.equal(logged.length, 0);
});

test("chatTrace prints when debug:chat is enabled", () => {
  store.set("debug:chat", "1");
  chatTrace("[ChatUI] Resume check:", "x");
  assert.deepEqual(logged, [["[ChatUI] Resume check:", "x"]]);
});
