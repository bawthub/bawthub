import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { trackResizePointer } from "./resizePointer";

function pointerHarness(t: TestContext) {
  const target = new EventTarget();
  const frames = new Map<number, FrameRequestCallback>();
  let next = 0;
  for (const [name, value] of Object.entries({
    window: target,
    requestAnimationFrame: (callback: FrameRequestCallback) => { frames.set(++next, callback); return next; },
    cancelAnimationFrame: (id: number) => frames.delete(id),
  })) {
    const previous = Object.getOwnPropertyDescriptor(globalThis, name);
    Object.defineProperty(globalThis, name, { configurable: true, value });
    t.after(() => {
      if (previous) Object.defineProperty(globalThis, name, previous);
      else Reflect.deleteProperty(globalThis, name);
    });
  }
  let captured: number | null = null;
  return {
    start: {
      pointerId: 1,
      currentTarget: {
        setPointerCapture: (id: number) => { captured = id; },
        hasPointerCapture: (id: number) => captured === id,
      },
    },
    captured: () => captured,
    release: () => { captured = null; },
    move: (x: number, pointerId = 1) => target.dispatchEvent(Object.assign(new Event("pointermove"), { clientX: x, pointerId })),
    up: (type = "pointerup", pointerId = 1) => target.dispatchEvent(Object.assign(new Event(type), { pointerId })),
    frames,
    flush: () => {
      const callbacks = [...frames.values()];
      frames.clear();
      callbacks.forEach((callback) => callback(0));
    },
  };
}

test("resize moves coalesce, invalid extents preserve pending values, and up detaches", (t) => {
  const h = pointerHarness(t);
  const values: number[] = [];
  const finishes: (number | null)[] = [];
  const stop = trackResizePointer(h.start, {
    project: (event) => event.clientX < 0 ? null : event.clientX,
    apply: (value) => values.push(value),
    finish: (pending) => finishes.push(pending),
  });
  h.move(40); h.move(60); h.move(-1);
  assert.equal(h.frames.size, 1);
  assert.deepEqual(values, []);
  h.flush();
  assert.deepEqual(values, [60]);
  h.up(); h.move(80); h.up();
  assert.deepEqual(finishes, [null]);
  assert.equal(h.frames.size, 0);
  stop();
});

test("multi-pane cancellation saves the pending array before its frame settles", (t) => {
  const h = pointerHarness(t);
  let saved: number[] | null = null;
  let applied: number[] | null = null;
  const stop = trackResizePointer(h.start, {
    project: (event) => [event.clientX, 100 - event.clientX],
    apply: (value) => { applied = value; },
    finish: (pending) => { saved = pending; },
  });
  h.move(35);
  h.up("pointercancel");
  assert.deepEqual(saved, [35, 65]);
  assert.equal(applied, null);
  h.flush();
  assert.deepEqual(applied, saved);
  stop();
});

test("unmount cleanup cancels pending work and removes pointer listeners", (t) => {
  const h = pointerHarness(t);
  let calls = 0;
  const stop = trackResizePointer(h.start, { project: (event) => event.clientX, apply: () => calls++, finish: () => calls++ });
  h.move(50);
  stop();
  h.move(70); h.up(); h.flush();
  assert.equal(calls, 0);
  assert.equal(h.frames.size, 0);
});

test("the handle captures the pointer, and losing capture ends the drag once", (t) => {
  const h = pointerHarness(t);
  const finishes: (number | null)[] = [];
  trackResizePointer(h.start, { project: (event) => event.clientX, apply: () => {}, finish: (pending) => finishes.push(pending) });
  assert.equal(h.captured(), 1);
  // A touch's first target loses the pointer to the handle: still dragging.
  h.up("lostpointercapture");
  assert.deepEqual(finishes, []);
  h.move(40);
  h.release();
  h.up("lostpointercapture"); h.up();
  assert.deepEqual(finishes, [40]);
});

test("a second pointer neither moves nor ends the drag", (t) => {
  const h = pointerHarness(t);
  const finishes: (number | null)[] = [];
  trackResizePointer(h.start, { project: (event) => event.clientX, apply: () => {}, finish: (pending) => finishes.push(pending) });
  h.move(40);
  h.move(90, 2); h.up("pointerup", 2);
  assert.deepEqual(finishes, []);
  h.up();
  assert.deepEqual(finishes, [40]);
});
