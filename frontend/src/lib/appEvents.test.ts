import assert from "node:assert/strict";
import test from "node:test";
import { emitAppEvent, onAppEvent } from "./appEvents";

test("events reach their listeners until they unsubscribe, and a listener can claim one", (t) => {
  const had = Object.getOwnPropertyDescriptor(globalThis, "window");
  t.after(() => { if (had) Object.defineProperty(globalThis, "window", had); else delete (globalThis as { window?: unknown }).window; });

  assert.equal(emitAppEvent("app:bots-updated"), false, "no window: nothing to do");
  assert.doesNotThrow(onAppEvent("app:bots-updated", () => assert.fail("no window to hear it")));

  Object.defineProperty(globalThis, "window", { value: new EventTarget(), configurable: true });
  const seen: unknown[] = [];
  const off = onAppEvent(["app:sse-error", "app:health-changed"], (detail, event) => seen.push([event.type, detail]));
  assert.equal(emitAppEvent("app:sse-error", { attempt: 2 }), false);
  emitAppEvent("app:health-changed", { status: "ok" });
  off();
  emitAppEvent("app:sse-error", { attempt: 3 });
  assert.deepEqual(seen, [["app:sse-error", { attempt: 2 }], ["app:health-changed", { status: "ok" }]]);

  const release = onAppEvent("app:open-thread-switcher", (_detail, event) => event.preventDefault());
  assert.equal(emitAppEvent("app:open-thread-switcher", {}), true);
  release();
  assert.equal(emitAppEvent("app:open-thread-switcher", {}), false);
});
