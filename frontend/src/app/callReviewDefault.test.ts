// TASK-4914: the review countdown defaults to 1 second, and a saved choice wins, Off included.
import assert from "node:assert/strict";
import test from "node:test";
import { DEVICE_PREF_KEYS } from "@/lib/prefKeys";

const saved = new Map<string, string>();
Object.defineProperty(globalThis, "localStorage", {
  configurable: true,
  value: { getItem: (key: string) => saved.get(key) ?? null, setItem: () => {}, removeItem: () => {} },
});

/** The store reads the choice once, as the page loads. */
const onLoad = async (choice: string | null): Promise<number> => {
  saved.clear();
  if (choice !== null) saved.set(DEVICE_PREF_KEYS.callReviewSeconds, choice);
  const page: typeof import("./voiceCallControls") = await import(`./voiceCallControls.ts?saved=${choice}`);
  return page.useVoiceCallControls.getState().reviewSeconds;
};

test("a caller who never chose gets 1 second", async () => {
  assert.equal(await onLoad(null), 1);
});

test("a saved choice wins, Off included", async () => {
  assert.equal(await onLoad("0"), 0);
  assert.equal(await onLoad("3"), 3);
});
