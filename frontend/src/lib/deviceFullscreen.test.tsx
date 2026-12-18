import assert from "node:assert/strict";
import test from "node:test";
import React, { act } from "react";
import { Window } from "happy-dom";

// TASK-3463: Android's WebView has no page full screen, so inside the phone
// app the Full screen switch drives the shell's system-bar hiding instead.
const win = new Window({ url: "http://localhost/chat" });
Object.defineProperties(globalThis, {
  window: { configurable: true, value: win },
  document: { configurable: true, value: win.document },
  navigator: { configurable: true, value: win.navigator },
  IS_REACT_ACT_ENVIRONMENT: { configurable: true, value: true },
});
// Like WebView: no page full screen.
Object.defineProperty(win.document, "fullscreenEnabled", { configurable: true, value: false });

const calls: Array<[string, unknown]> = [];
const listeners = new Map<string, (data: unknown) => void>();
let shellOn = false;
Object.defineProperty(win, "Capacitor", {
  configurable: true,
  value: {
    isNativePlatform: () => true,
    isPluginAvailable: () => true,
    nativePromise: async (_plugin: string, method: string, options?: { on?: boolean }) => {
      calls.push([method, options]);
      if (method === "info") return { shellApi: 1, appVersion: "t", platform: "android", capabilities: ["fullscreen"], callSupported: false };
      if (method === "fullscreen") return { on: shellOn };
      if (method === "setFullscreen") {
        shellOn = options?.on === true;
        return { on: shellOn };
      }
      return {};
    },
    addListener: (_plugin: string, event: string, cb: (data: unknown) => void) => {
      listeners.set(event, cb);
      return { remove: () => listeners.delete(event) };
    },
  },
});

test("in the app the switch shows and turns the shell's full screen on and off", async () => {
  const { createRoot } = await import("react-dom/client");
  const { DeviceFullscreen, useDeviceFullscreen, useFullscreenSupported } = await import("./deviceFullscreen");
  let toggle: () => void = () => {};
  function Probe() {
    const supported = useFullscreenSupported();
    const [on, t] = useDeviceFullscreen();
    toggle = t;
    return <span data-supported={String(supported)} data-on={String(on)} />;
  }
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const settle = () => act(async () => { for (let i = 0; i < 5; i++) await Promise.resolve(); });
  const span = () => host.querySelector("span")!;
  const html = document.documentElement;
  try {
    await act(async () => root.render(<><DeviceFullscreen /><Probe /></>));
    await settle();
    assert.equal(span().getAttribute("data-supported"), "true");
    assert.equal(span().getAttribute("data-on"), "false");

    await act(async () => toggle());
    await settle();
    assert.deepEqual(calls.find(([m]) => m === "setFullscreen"), ["setFullscreen", { on: true }]);
    assert.equal(span().getAttribute("data-on"), "true");
    assert.equal(html.hasAttribute("data-device-fullscreen"), true);

    // The shell reports a change (e.g. a new page asked first): the switch follows.
    await act(async () => listeners.get("fullscreen")?.({ on: false }));
    assert.equal(span().getAttribute("data-on"), "false");
    assert.equal(html.hasAttribute("data-device-fullscreen"), false);
  } finally {
    await act(async () => root.unmount());
    host.remove();
  }
});
