import { strict as assert } from "node:assert";
import { test } from "node:test";
import { createSseResumeLifecycle, firstConnectReplayPending, firstConnectSinceQuery, reconnectDelayMs } from "./sseResumeLifecycle";

// TASK-3691: a socket that kept delivering frames while hidden is live; a tab
// return does nothing (no reconnect, so no replay or re-read).
test("tab return keeps a live socket", () => {
  const originalNow = Date.now;
  const originalDocument = globalThis.document;
  const originalEventSource = globalThis.EventSource;
  const originalWindow = globalThis.window;
  const bus = new EventTarget();
  let resyncs = 0;
  bus.addEventListener("app:resync", () => { resyncs++; });
  let now = 100_000;
  let visibilityState = "visible";
  let closed = 0;
  let reconnects = 0;
  try {
    Date.now = () => now;
    Object.defineProperty(globalThis, "window", { configurable: true, value: bus });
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
    assert.equal(closed, 0);
    assert.equal(reconnects, 0);
    assert.equal(state.es, socket);
    // Every data re-read keys off app:resync, so none means zero requests.
    assert.equal(resyncs, 0);
  } finally {
    Date.now = originalNow;
    Object.defineProperty(globalThis, "window", { configurable: true, value: originalWindow });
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

// TASK-2029/TASK-3691: a frozen tab (iOS Safari keeps the socket OPEN with JS
// frozen) processed no frames, so it fails the liveness check on return and
// reconnects with the resume cursor, carrying its true gap.
test("frozen tab return reconnects with its gap", () => {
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
    now += 40_000; // frozen: no frame processed, so lastActivityAt went stale
    visibilityState = "visible";
    lifecycle.onVisibilityChange();
    assert.equal(closes, 1);
    assert.equal(reconnects, 1);
    assert.equal(state.es, null);
    assert.equal(state.pendingGapMs, 40_000);
  } finally {
    Date.now = originalNow;
    Object.defineProperty(globalThis, "document", { configurable: true, value: originalDocument });
    Object.defineProperty(globalThis, "EventSource", { configurable: true, value: originalEventSource });
  }
});

// TASK-3181: the first connect replays from page load; its resync waits for the verdict.
test("first connect asks for a replay from page load and resyncs only if the replay had a gap", () => {
  const originalWindow = globalThis.window;
  const bus = new EventTarget();
  const reasons: unknown[] = [];
  bus.addEventListener("app:resync", (event) => reasons.push((event as CustomEvent).detail));
  try {
    Object.defineProperty(globalThis, "window", { configurable: true, value: bus });
    const base = {
      es: null as EventSource | null, reconnectTimer: null, attempt: 0, wasHidden: false,
      hiddenAt: null, disconnectedAt: null, pendingGapMs: 0, lastActivityAt: 0,
    } as Parameters<typeof createSseResumeLifecycle>[0];
    const now = 1_700_000_010_000;
    assert.equal(firstConnectSinceQuery(base, 1_700_000_000_500.7), "&since=1699999995500");
    const ts = new Date(now + 1_000).toISOString();
    assert.equal(firstConnectReplayPending({ since_applied: true, ts }, true, now), true);
    assert.equal(firstConnectReplayPending({ since_applied: true, ts }, false, now), false);
    assert.equal(firstConnectReplayPending({ since_applied: false, ts }, true, now), false);
    assert.equal(firstConnectReplayPending({ ts }, true, now), false); // older server
    assert.equal(firstConnectReplayPending({ since_applied: true, ts: new Date(now + 10_000).toISOString() }, true, now), false);

    // Gapless replay: no resync at all on the cold load.
    const covered = { ...base };
    const a = createSseResumeLifecycle(covered, () => false, () => {});
    a.resyncAfterHello(0, true);
    a.onSinceReplay('{"covered":true}');
    assert.deepEqual(reasons, []);
    assert.equal(firstConnectSinceQuery(covered, 1_700_000_000_000), ""); // later connects resume by cursor
    a.onSinceReplay('{"covered":false}'); // a stray second verdict changes nothing
    assert.deepEqual(reasons, []);
    // TASK-3691: a reconnect waits for its verdict too; covered = no resync.
    a.resyncAfterHello(500, true);
    a.onSinceReplay('{"covered":true}');
    assert.deepEqual(reasons, []);
    a.resyncAfterHello(700, true);
    assert.deepEqual(a.onSinceReplay('{"covered":false}'), { reason: "reconnect", gapMs: 700 });
    assert.deepEqual(reasons, [{ reason: "reconnect", gapMs: 700 }]);
    a.resyncAfterHello(500, false); // an older server sends no verdict: resync at hello
    assert.deepEqual(reasons.at(-1), { reason: "reconnect", gapMs: 500 });
    reasons.length = 0;
    a.resyncAfterHello(500, false);
    reasons.length = 1;

    // Replay with a gap: the deferred connect resync fires on the verdict.
    const gap = createSseResumeLifecycle({ ...base }, () => false, () => {});
    gap.resyncAfterHello(0, true);
    assert.equal(reasons.length, 1);
    gap.onSinceReplay('{"covered":false}');
    assert.deepEqual(reasons.at(-1), { reason: "connect", gapMs: 0 });

    // Stream drops before the verdict: the dropped connection never got one, so
    // its unproven resync fires at the next hello along with that hello's own
    // reconnect resync; the new hello then needs no verdict of its own.
    const dropped = createSseResumeLifecycle({ ...base }, () => false, () => {});
    dropped.resyncAfterHello(0, true);
    dropped.noteDropped();
    const before = reasons.length;
    dropped.resyncAfterHello(2_000, true);
    assert.deepEqual(reasons.slice(before), [
      { reason: "connect", gapMs: 0 },
      { reason: "reconnect", gapMs: 2_000 },
    ]);
    assert.equal(dropped.onSinceReplay('{"covered":false}'), null);

    // TASK-3691: a new boot id (app restarted) resyncs at hello even though a
    // verdict is coming, and reports the restart so the stream rebases; the
    // same boot id waits for the verdict as usual.
    const boot = createSseResumeLifecycle({ ...base }, () => false, () => {});
    assert.equal(boot.resyncAfterHello(0, true, "boot-a"), false);
    boot.onSinceReplay('{"covered":true}');
    const beforeBoot = reasons.length;
    assert.equal(boot.resyncAfterHello(300, true, "boot-a"), false);
    assert.equal(reasons.length, beforeBoot);
    boot.onSinceReplay('{"covered":true}');
    assert.equal(boot.resyncAfterHello(400, true, "boot-b"), true);
    assert.deepEqual(reasons.slice(beforeBoot), [{ reason: "reconnect", gapMs: 400 }]);
    assert.equal(boot.onSinceReplay('{"covered":true}'), null);

    // Server ignored since: resync at hello as before.
    const fresh = createSseResumeLifecycle({ ...base }, () => false, () => {});
    fresh.resyncAfterHello(0, false);
    assert.deepEqual(reasons.at(-1), { reason: "connect", gapMs: 0 });
  } finally {
    Object.defineProperty(globalThis, "window", { configurable: true, value: originalWindow });
  }
});

// TASK-4883: Home sorts its bots again on a return, so each return is announced
// once, and only when the window is current: at once on a live socket, after the
// replay's verdict on a dead one.
test("a return from hidden is announced once the stream has caught up", () => {
  const originals = { window: globalThis.window, document: globalThis.document, EventSource: globalThis.EventSource };
  const set = (name: string, value: unknown) => Object.defineProperty(globalThis, name, { configurable: true, value });
  const bus = new EventTarget();
  const seen: unknown[] = [];
  bus.addEventListener("app:resync", () => seen.push("resync"));
  bus.addEventListener("app:returned", (event) => seen.push((event as CustomEvent).detail));
  let visibilityState = "visible";
  try {
    set("window", bus);
    set("document", { get visibilityState() { return visibilityState; } });
    set("EventSource", { OPEN: 1 });
    const socket = () => ({ readyState: 1, close: () => {} }) as unknown as EventSource;
    const state: Parameters<typeof createSseResumeLifecycle>[0] = {
      es: socket(), reconnectTimer: null, attempt: 0, wasHidden: false,
      hiddenAt: null, disconnectedAt: null, pendingGapMs: 0, lastActivityAt: Date.now(),
    };
    const lifecycle = createSseResumeLifecycle(state, () => false, () => {});
    const leaveAndReturn = (frozen: boolean) => {
      visibilityState = "hidden";
      lifecycle.onVisibilityChange();
      state.lastActivityAt = Date.now() - (frozen ? 60_000 : 0);
      visibilityState = "visible";
      lifecycle.onVisibilityChange();
    };
    const take = () => seen.splice(0);

    leaveAndReturn(false);
    assert.deepEqual(take(), [{ rereading: false }]);

    leaveAndReturn(true);
    state.es = socket();
    lifecycle.resyncAfterHello(60_000, true);
    assert.deepEqual(take(), [], "the replay may still bring turns this window missed");
    lifecycle.onSinceReplay('{"covered":true}');
    assert.deepEqual(take(), [{ rereading: false }]);

    leaveAndReturn(true);
    state.es = socket();
    lifecycle.resyncAfterHello(60_000, true);
    lifecycle.onSinceReplay('{"covered":false}');
    assert.deepEqual(take(), ["resync", { rereading: true }]);

    leaveAndReturn(true);
    lifecycle.noteDropped();
    state.es = socket();
    lifecycle.resyncAfterHello(60_000);
    assert.deepEqual(take(), ["resync", { rereading: true }]);

    lifecycle.resyncAfterHello(1_000); // a drop while the page is in view is no return
    assert.deepEqual(take(), ["resync"]);
  } finally {
    for (const [name, value] of Object.entries(originals)) set(name, value);
  }
});

test("a page retries every few seconds for the first minute of an outage, then backs off", () => {
  const delays = Array.from({ length: 17 }, (_, attempt) => reconnectDelayMs(attempt));
  assert.deepEqual(delays.slice(0, 4), [1000, 2000, 4000, 4000]);
  assert.equal(delays.slice(0, 15).reduce((sum, ms) => sum + ms, 0), 55_000);
  assert.deepEqual(delays.slice(15), [30_000, 30_000]);
});
