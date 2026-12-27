import assert from "node:assert/strict";
import { test } from "node:test";
import { startSolidNavWhileTurning, TURN_MS } from "./SolidNavWhileTurning";

function setup() {
  const listeners = new Map<string, () => void>();
  const win = {
    innerWidth: 400,
    addEventListener: (ev: string, fn: () => void) => listeners.set(ev, fn),
    removeEventListener: (ev: string) => listeners.delete(ev),
  };
  (globalThis as { window?: unknown }).window = win;
  const root = { dataset: {} as Record<string, string> } as unknown as HTMLElement;
  return { listeners, win, root };
}

test("the menu is solid only while the phone turns (TASK-4357)", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { listeners, win, root } = setup();
  const stop = startSolidNavWhileTurning(root);

  listeners.get("resize")!();
  assert.equal("turning" in root.dataset, false, "the keyboard opening is not a turn");

  listeners.get("orientationchange")!();
  assert.equal("turning" in root.dataset, true);
  t.mock.timers.tick(TURN_MS - 1);
  win.innerWidth = 800;
  listeners.get("resize")!();
  t.mock.timers.tick(TURN_MS - 1);
  assert.equal("turning" in root.dataset, true, "a late resize extends it");
  t.mock.timers.tick(1);
  assert.equal("turning" in root.dataset, false);

  listeners.get("orientationchange")!();
  stop();
  assert.equal("turning" in root.dataset, false);
  assert.equal(listeners.size, 0);
});
