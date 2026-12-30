import { afterEach, beforeEach, it, mock } from "node:test";
import assert from "node:assert/strict";
import { createMouseTrail } from "./mouseTrail";
import type { Frame } from "./callWindowLink";

let onMove: ((event: object) => void) | null = null;
let frames: Frame[] = [];
const send = (frame: Frame) => { frames.push(frame); };
const flush = async () => { for (let i = 0; i < 5; i++) await Promise.resolve(); };

beforeEach(() => {
  frames = [];
  onMove = null;
  mock.timers.enable({ apis: ["setTimeout", "Date"] });
  (globalThis as { window?: unknown }).window = {
    devicePixelRatio: 2,
    addEventListener: (_: string, fn: (event: object) => void) => { onMove = fn; },
    removeEventListener: () => { onMove = null; },
  };
});
afterEach(() => {
  mock.timers.reset();
  delete (globalThis as { window?: unknown }).window;
});

it("reports a second of mouse movement only while the server is looking", () => {
  const mouse = createMouseTrail(send);
  assert.equal(onMove, null);
  mouse.receive({ type: "locate" });
  onMove!({ pointerType: "touch", clientX: 1, clientY: 1 });
  assert.deepEqual(frames, []);
  onMove!({ pointerType: "mouse", clientX: 1, clientY: 2 });
  assert.deepEqual(frames, [{ type: "moving" }]);
  mock.timers.tick(500);
  onMove!({ pointerType: "mouse", clientX: 10, clientY: 20 });
  mock.timers.tick(500);
  assert.deepEqual(frames.at(-1), { type: "trail", points: [[0, 2, 4], [500, 20, 40]] });

  // Nothing proven yet: it waits before it tries again.
  onMove!({ pointerType: "mouse", clientX: 1, clientY: 2 });
  assert.equal(frames.length, 2);
  mock.timers.tick(1_000);
  onMove!({ pointerType: "mouse", clientX: 1, clientY: 2 });
  assert.equal(frames.length, 3);
  mouse.receive({ type: "located" });
  assert.equal(onMove, null);
  mock.timers.tick(5_000);
  assert.equal(frames.length, 3);
});

it("the avatar window reports where the mouse is on its screen", async () => {
  let x = 0;
  const mouse = createMouseTrail(send, async () => ({ x: (x += 10), y: 5 }));
  mouse.receive({ type: "track" });
  for (let i = 0; i < 26; i++) { await flush(); mock.timers.tick(40); }
  await flush();
  const [{ type, points }] = frames as [{ type: string; points: number[][] }];
  assert.equal(type, "trail");
  assert.deepEqual(points.slice(0, 2), [[0, 10, 5], [40, 20, 5]]);
  assert.equal(points.length, 25);
});

it("a window that can't see the screen reports nothing", async () => {
  createMouseTrail(send, async () => null).receive({ type: "track" });
  await flush();
  assert.deepEqual(frames, []);
});
