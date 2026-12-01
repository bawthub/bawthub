import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { dismissStartupSplash } from "./dismissStartupSplash";

function setup(t: TestContext, present = true) {
  const listeners = new Map<string, (event: Partial<TransitionEvent>) => void>();
  const timers = new Map<number, () => void>();
  let scheduled = 0;
  const splash = {
    style: { opacity: "", display: "flex", pointerEvents: "auto" },
    attributes: new Map<string, string>(),
    setAttribute(name: string, value: string) { this.attributes.set(name, value); },
    addEventListener(name: string, listener: (event: Partial<TransitionEvent>) => void) { listeners.set(name, listener); },
    removeEventListener(name: string) { listeners.delete(name); },
  };
  const globals = {
    document: { getElementById: (id: string) => present && id === "app-splash" ? splash : null },
    window: {
      setTimeout(callback: () => void, delay: number) {
        assert.equal(delay, 400);
        timers.set(++scheduled, callback);
        return scheduled;
      },
      clearTimeout(id: number) { timers.delete(id); },
    },
  };
  for (const [name, value] of Object.entries(globals)) {
    const previous = Object.getOwnPropertyDescriptor(globalThis, name);
    Object.defineProperty(globalThis, name, { configurable: true, value });
    t.after(() => {
      if (previous) Object.defineProperty(globalThis, name, previous);
      else Reflect.deleteProperty(globalThis, name);
    });
  }
  return {
    splash, listeners, timers,
    scheduled: () => scheduled,
    transition(type: string, propertyName = "opacity", target: unknown = splash) {
      listeners.get(type)?.({ target: target as EventTarget, propertyName });
    },
  };
}

test("splash releases pointer input immediately, before the fade completes", t => {
  const { splash, timers } = setup(t);
  dismissStartupSplash();
  assert.equal(splash.style.pointerEvents, "none");
  assert.equal(splash.style.opacity, "0");
  assert.equal(splash.attributes.get("aria-hidden"), "true");
  assert.equal(timers.size, 1);
});

test("absent transitionend cannot leave a transparent fullscreen overlay", t => {
  const { splash, timers, listeners } = setup(t);
  dismissStartupSplash();
  [...timers.values()][0]();
  assert.equal(splash.style.display, "none");
  assert.equal(timers.size, 0);
  assert.equal(listeners.size, 0);
});

for (const type of ["transitionend", "transitioncancel"]) {
  test(`${type} retires splash and cleans up fallback and listeners`, t => {
    const { splash, transition, timers, listeners } = setup(t);
    dismissStartupSplash();
    transition(type);
    assert.equal(splash.style.display, "none");
    assert.equal(timers.size, 0);
    assert.equal(listeners.size, 0);
  });
}

test("child and unrelated-property transitions do not dismiss splash early", t => {
  const { splash, transition, timers } = setup(t);
  dismissStartupSplash();
  transition("transitionend", "opacity", {});
  transition("transitionend", "transform");
  assert.equal(splash.style.display, "flex");
  assert.equal(timers.size, 1);
  transition("transitionend");
  assert.equal(splash.style.display, "none");
});

test("entry point and shell calls share one idempotent dismissal", t => {
  const { splash, timers, listeners, scheduled } = setup(t);
  dismissStartupSplash();
  dismissStartupSplash();
  assert.equal(scheduled(), 1);
  assert.equal(listeners.size, 2);
  [...timers.values()][0]();
  dismissStartupSplash();
  assert.equal(splash.style.display, "none");
  assert.equal(scheduled(), 1);
  assert.equal(listeners.size, 0);
});

test("missing splash is harmless", t => {
  const { scheduled } = setup(t, false);
  dismissStartupSplash();
  assert.equal(scheduled(), 0);
});
