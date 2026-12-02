import assert from "node:assert/strict";
import test from "node:test";
import { CLICK_WAIT_MS, installMultiTouchTapRescue } from "./multiTouchTap";

type Listener = (event: unknown) => void;

function harness(opts: { canvas?: boolean; field?: boolean } = {}) {
  const listeners = new Map<string, Listener>();
  const timers = new Map<number, () => void>();
  let nextTimer = 0;
  const clicks: Array<{ x: number; y: number }> = [];
  let focused = 0;
  const target = {
    closest: (selector: string) => {
      if (selector === "canvas") return opts.canvas ? {} : null;
      return opts.field ? { focus: () => { focused += 1; } } : null;
    },
    dispatchEvent: (event: { clientX: number; clientY: number }) => {
      clicks.push({ x: event.clientX, y: event.clientY });
      return true;
    },
  };
  class FakeMouseEvent {
    clientX: number;
    clientY: number;
    constructor(_type: string, init: { clientX: number; clientY: number }) {
      this.clientX = init.clientX;
      this.clientY = init.clientY;
    }
  }
  const win = {
    innerWidth: 800,
    document: { elementFromPoint: () => target },
    MouseEvent: FakeMouseEvent,
    addEventListener: (type: string, fn: Listener) => listeners.set(type, fn),
    removeEventListener: (type: string) => listeners.delete(type),
    setTimeout: (fn: () => void, ms: number) => {
      assert.equal(ms, CLICK_WAIT_MS);
      timers.set(++nextTimer, fn);
      return nextTimer;
    },
    clearTimeout: (id: number) => timers.delete(id),
  };
  const uninstall = installMultiTouchTapRescue(win as unknown as Window);
  const pointer = (type: string, id: number, x: number, y: number, timeStamp: number, pointerType = "touch") =>
    listeners.get(type)!({ pointerId: id, pointerType, clientX: x, clientY: y, timeStamp });
  const nativeClick = (timeStamp: number) => listeners.get("click")!({ isTrusted: true, timeStamp });
  const flush = () => {
    const pending = [...timers.values()];
    timers.clear();
    pending.forEach((fn) => fn());
  };
  return { pointer, nativeClick, flush, clicks, focused: () => focused, listeners, uninstall };
}

// A thumb resting near the edge, then a quick tap in the middle of the screen.
function restingThumbTap(h: ReturnType<typeof harness>, tap = { x: 400, y: 300, upAt: 1150 }) {
  h.pointer("pointerdown", 1, 790, 500, 0);
  h.pointer("pointerdown", 2, tap.x, tap.y, 1000);
  h.pointer("pointerup", 2, tap.x, tap.y, tap.upAt);
}

test("re-delivers a tap the browser dropped while another finger rested on the screen", () => {
  const h = harness();
  restingThumbTap(h);
  h.flush();
  assert.deepEqual(h.clicks, [{ x: 400, y: 300 }]);
});

test("does nothing when the browser sent its own click", () => {
  const h = harness();
  restingThumbTap(h);
  h.nativeClick(1151);
  h.flush();
  assert.deepEqual(h.clicks, []);
});

test("does nothing when a control handled the tap in touchend", () => {
  const h = harness();
  restingThumbTap(h);
  h.listeners.get("touchend")!({ defaultPrevented: true, timeStamp: 1151 });
  h.flush();
  assert.deepEqual(h.clicks, []);
});

test("ignores single-finger taps, long presses, drags, edge contacts and mouse", () => {
  const single = harness();
  single.pointer("pointerdown", 1, 400, 300, 0);
  single.pointer("pointerup", 1, 400, 300, 100);
  single.flush();
  assert.deepEqual(single.clicks, []);

  const long = harness();
  restingThumbTap(long, { x: 400, y: 300, upAt: 1600 });
  long.flush();
  assert.deepEqual(long.clicks, []);

  const drag = harness();
  drag.pointer("pointerdown", 1, 790, 500, 0);
  drag.pointer("pointerdown", 2, 400, 300, 1000);
  drag.pointer("pointermove", 2, 400, 340, 1050);
  drag.pointer("pointerup", 2, 400, 340, 1100);
  drag.flush();
  assert.deepEqual(drag.clicks, []);

  const edge = harness();
  edge.pointer("pointerdown", 1, 400, 300, 0);
  edge.pointer("pointerdown", 2, 795, 500, 100);
  edge.pointer("pointerup", 2, 795, 500, 150);
  edge.flush();
  assert.deepEqual(edge.clicks, []);

  const mouse = harness();
  mouse.pointer("pointerdown", 1, 400, 300, 0, "mouse");
  mouse.pointer("pointerdown", 2, 400, 300, 10, "mouse");
  mouse.pointer("pointerup", 2, 400, 300, 20, "mouse");
  mouse.flush();
  assert.deepEqual(mouse.clicks, []);
});

test("rescues at most one tap per multi-touch contact", () => {
  const h = harness();
  h.pointer("pointerdown", 1, 300, 300, 0);
  h.pointer("pointerdown", 2, 500, 300, 10);
  h.pointer("pointerup", 1, 300, 300, 100);
  h.pointer("pointerup", 2, 500, 300, 110);
  h.flush();
  assert.equal(h.clicks.length, 1);
});

test("skips canvases and focuses text fields before clicking", () => {
  const canvas = harness({ canvas: true });
  restingThumbTap(canvas);
  canvas.flush();
  assert.deepEqual(canvas.clicks, []);

  const field = harness({ field: true });
  restingThumbTap(field);
  field.flush();
  assert.equal(field.focused(), 1);
  assert.equal(field.clicks.length, 1);
});

test("uninstall removes listeners and pending rescues", () => {
  const h = harness();
  restingThumbTap(h);
  h.uninstall();
  h.flush();
  assert.deepEqual(h.clicks, []);
  assert.equal(h.listeners.size, 0);
});
