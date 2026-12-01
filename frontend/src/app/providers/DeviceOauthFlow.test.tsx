import assert from "node:assert/strict";
import test from "node:test";
import React, { act, StrictMode } from "react";
import { Window } from "happy-dom";
import { DeviceOauthFlow } from "./ProviderConnections";
import { providersApi } from "./useProviders";

const window = new Window({ url: "http://localhost/" });
Object.defineProperties(globalThis, {
  window: { configurable: true, value: window },
  document: { configurable: true, value: window.document },
  navigator: { configurable: true, value: window.navigator },
  IS_REACT_ACT_ENVIRONMENT: { configurable: true, value: true },
});

// TASK-2197: the setup wizard re-renders with a new inline onDone right after
// the device code appears; that used to stop the poll loop before its first poll.
test("device flow keeps polling across parent re-renders with a new inline onDone", async () => {
  const api = providersApi as unknown as Record<string, unknown>;
  const orig = { start: api.startDeviceFlow, poll: api.pollDeviceFlow, timeout: globalThis.setTimeout };
  let starts = 0;
  let polls = 0;
  api.startDeviceFlow = async () => {
    starts++;
    return { device_code: "dc", user_code: "ABCD-1234", verification_uri: "https://example.test/device", interval: 5, expires_in: 900 };
  };
  api.pollDeviceFlow = async () => (++polls < 2 ? { status: "pending" } : { status: "authorized" });
  // Skip the real poll interval.
  globalThis.setTimeout = ((fn: () => void) => orig.timeout(fn, 0)) as typeof setTimeout;

  const { createRoot } = await import("react-dom/client");
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const done: string[] = [];
  const render = () => root.render(<StrictMode><DeviceOauthFlow providerId="openai" onDone={() => done.push("done")} /></StrictMode>);
  try {
    await act(async () => render());
    // Parent refresh: same flow, brand-new onDone identity, several times.
    for (let i = 0; i < 3; i++) await act(async () => render());
    for (let i = 0; i < 20 && !done.length; i++) await act(async () => { await new Promise((r) => orig.timeout(r, 5)); });
    assert.equal(starts, 1, "one device code, not restarted");
    assert.equal(polls, 2, "kept polling until authorized");
    assert.deepEqual(done, ["done"]);
    assert.match(host.textContent ?? "", /Connected/);
  } finally {
    globalThis.setTimeout = orig.timeout;
    api.startDeviceFlow = orig.start;
    api.pollDeviceFlow = orig.poll;
    await act(async () => root.unmount());
    host.remove();
  }
});
