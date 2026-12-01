import { strict as assert } from "node:assert";
import { test } from "node:test";
import { createSseResumeLifecycle } from "./sseResumeLifecycle";

test("long mobile suspension forces reconnection despite a healthy-looking socket", () => {
  const originalNow = Date.now;
  const originalDocument = globalThis.document;
  const originalEventSource = globalThis.EventSource;
  let now = 100_000;
  let visibilityState = "visible";
  let closed = 0;
  let reconnects = 0;
  try {
    Date.now = () => now;
    Object.defineProperty(globalThis, "document", { configurable: true, value: { get visibilityState() { return visibilityState; } } });
    Object.defineProperty(globalThis, "EventSource", { configurable: true, value: { OPEN: 1 } });
    const socket = { readyState: 1, close: () => { closed++; } } as unknown as EventSource;
    const state = {
      es: socket, reconnectTimer: null, attempt: 0, wasHidden: false,
      hiddenAt: null, disconnectedAt: null, pendingGapMs: 0, lastActivityAt: now,
    };
    const lifecycle = createSseResumeLifecycle(state, () => false, () => { reconnects++; });
    visibilityState = "hidden";
    lifecycle.onVisibilityChange();
    now += 31_000;
    state.lastActivityAt = now; // heartbeat still arrives while tab is hidden
    visibilityState = "visible";
    lifecycle.onVisibilityChange();
    assert.equal(closed, 1);
    assert.equal(reconnects, 1);
    assert.equal(state.pendingGapMs, 31_000);
  } finally {
    Date.now = originalNow;
    Object.defineProperty(globalThis, "document", { configurable: true, value: originalDocument });
    Object.defineProperty(globalThis, "EventSource", { configurable: true, value: originalEventSource });
  }
});

// TASK-1184: one app:resync per hello, naming why the stream (re)connected.
test("each hello emits one app:resync with its cause", () => {
  const originalWindow = globalThis.window;
  const originalEventSource = globalThis.EventSource;
  const bus = new EventTarget();
  const reasons: unknown[] = [];
  bus.addEventListener("app:resync", (event) => reasons.push((event as CustomEvent).detail));
  try {
    Object.defineProperty(globalThis, "window", { configurable: true, value: bus });
    Object.defineProperty(globalThis, "EventSource", { configurable: true, value: { OPEN: 1 } });
    const state = {
      es: null as EventSource | null, reconnectTimer: null, attempt: 0, wasHidden: false,
      hiddenAt: null, disconnectedAt: null, pendingGapMs: 0, lastActivityAt: 0,
    };
    const lifecycle = createSseResumeLifecycle(state, () => false, () => {});
    lifecycle.resyncAfterHello(0); // first hello
    lifecycle.noteDropped(); // plain transport error
    lifecycle.resyncAfterHello(1_000);
    lifecycle.onOnline(); // network return, then retries fail before the hello
    lifecycle.noteDropped();
    lifecycle.resyncAfterHello(40_000);
    assert.deepEqual(reasons, [
      { reason: "connect", gapMs: 0 },
      { reason: "reconnect", gapMs: 1_000 },
      { reason: "online", gapMs: 40_000 },
    ]);
  } finally {
    Object.defineProperty(globalThis, "window", { configurable: true, value: originalWindow });
    Object.defineProperty(globalThis, "EventSource", { configurable: true, value: originalEventSource });
  }
});

// TASK-2029: an iOS app switch of ~30s left Safari's socket OPEN while the
// server marked events delivered; any hidden spell now reconnects (with the
// resume cursor) but still counts as a short gap.
test("short background trip reconnects but stays a short gap", () => {
  const originalNow = Date.now;
  const originalDocument = globalThis.document;
  const originalEventSource = globalThis.EventSource;
  let now = 200_000;
  let visibilityState = "visible";
  let reconnects = 0;
  let closes = 0;
  try {
    Date.now = () => now;
    Object.defineProperty(globalThis, "document", { configurable: true, value: { get visibilityState() { return visibilityState; } } });
    Object.defineProperty(globalThis, "EventSource", { configurable: true, value: { OPEN: 1 } });
    const state = {
      es: { readyState: 1, close: () => { closes++; } } as unknown as EventSource as EventSource | null,
      reconnectTimer: null, attempt: 0, wasHidden: false,
      hiddenAt: null, disconnectedAt: null, pendingGapMs: 0, lastActivityAt: now,
    };
    const lifecycle = createSseResumeLifecycle(state, () => false, () => { reconnects++; });
    visibilityState = "hidden";
    lifecycle.onVisibilityChange();
    now += 5_000;
    visibilityState = "visible";
    lifecycle.onVisibilityChange();
    assert.equal(closes, 1);
    assert.equal(reconnects, 1);
    assert.equal(state.es, null);
    assert.equal(state.pendingGapMs, 0);
  } finally {
    Date.now = originalNow;
    Object.defineProperty(globalThis, "document", { configurable: true, value: originalDocument });
    Object.defineProperty(globalThis, "EventSource", { configurable: true, value: originalEventSource });
  }
});
