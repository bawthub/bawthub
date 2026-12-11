import assert from "node:assert/strict";
import { test } from "node:test";
import { startIdleAnimationPause } from "./IdleAnimationPause";

test("pauses after the quiet time and resumes on input (TASK-2980)", async () => {
  const listeners = new Map<string, () => void>();
  (globalThis as { window?: unknown }).window = {
    addEventListener: (ev: string, fn: () => void) => listeners.set(ev, fn),
    removeEventListener: (ev: string) => listeners.delete(ev),
  };
  const root = { dataset: {} as Record<string, string> } as unknown as HTMLElement;
  const stop = startIdleAnimationPause(root, 20);
  assert.equal("idle" in root.dataset, false);
  await new Promise((r) => setTimeout(r, 40));
  assert.equal("idle" in root.dataset, true);
  listeners.get("pointerdown")?.();
  assert.equal("idle" in root.dataset, false);
  stop();
  assert.equal(listeners.size, 0);
});
