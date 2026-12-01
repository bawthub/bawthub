import assert from "node:assert/strict";
import test from "node:test";

import { dispatchUnifiedEvent } from "./useUnifiedEventStream";

// The unified stream must hand the profile notification to the app-level
// query owner, even if no chat pane (and thus no ChatUI listener) is mounted.
test("global bot profile change is dispatched without a per-user turn", () => {
  const previousWindow = globalThis.window;
  const target = new EventTarget();
  Object.defineProperty(globalThis, "window", { configurable: true, value: target });
  const events: Event[] = [];
  target.addEventListener("app:bot-profile-changed", (event) => events.push(event));
  try {
    dispatchUnifiedEvent(JSON.stringify({ _type: "bot_profile_changed", bot_id: "al" }));
    assert.equal(events.length, 1);
    assert.deepEqual((events[0] as CustomEvent).detail, {
      _type: "bot_profile_changed", bot_id: "al",
    });
  } finally {
    Object.defineProperty(globalThis, "window", { configurable: true, value: previousWindow });
  }
});
