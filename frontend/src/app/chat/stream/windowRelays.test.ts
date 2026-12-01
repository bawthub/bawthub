import assert from "node:assert/strict";
import test from "node:test";
import { relayWindowFrame } from "./windowRelays";

test("relayWindowFrame dispatches owned frames and ignores the rest", () => {
  const seen: Array<[string, unknown]> = [];
  const target = new EventTarget();
  const original = globalThis.window;
  Object.assign(globalThis, { window: target });
  for (const name of ["app:system-event", "app:bot-profile-changed", "app:auth-settings-changed"]) {
    target.addEventListener(name, (event) => seen.push([name, (event as CustomEvent).detail]));
  }
  try {
    const frame = { _type: "system_event", id: "7" };
    assert.equal(relayWindowFrame(frame), true);
    assert.equal(relayWindowFrame({ _type: "bot_profile_changed" }), true);
    assert.equal(relayWindowFrame({ _type: "auth_settings_changed" }), true);
    assert.equal(relayWindowFrame({ _type: "tool_event" }), false);
    assert.equal(relayWindowFrame({ _type: "constructor" }), false, "no prototype keys");
    assert.equal(relayWindowFrame(null), false);
    assert.deepEqual(seen.map(([name]) => name), ["app:system-event", "app:bot-profile-changed", "app:auth-settings-changed"]);
    assert.equal(seen[0][1], frame);
  } finally {
    Object.assign(globalThis, { window: original });
  }
});
