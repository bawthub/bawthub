import assert from "node:assert/strict";
import test, { mock } from "node:test";
import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { Window } from "happy-dom";
import { VoiceStopControl } from "./VoiceStopButton";

const win = new Window({ url: "http://localhost/chat" });
Object.defineProperties(globalThis, {
  window: { configurable: true, value: win }, document: { configurable: true, value: win.document },
  navigator: { configurable: true, value: win.navigator }, HTMLElement: { configurable: true, value: win.HTMLElement },
  CustomEvent: { configurable: true, value: win.CustomEvent },
  IS_REACT_ACT_ENVIRONMENT: { configurable: true, value: true },
});

test("TASK-3169 fix: Stop audio ignores a press until it has sat still, and re-arms when it moves", async () => {
  let clock = 5_000_000;
  const now = mock.method(performance, "now", () => clock);
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  let stops = 0;
  const render = (layoutKey: boolean) => act(async () => root.render(
    <VoiceStopControl playing onStop={() => { stops++; }} layoutKey={layoutKey} />,
  ));
  const button = () => host.querySelector<HTMLButtonElement>('[aria-label="Stop audio"]')!;
  try {
    await render(true);
    clock += 200; await act(async () => button().click());
    assert.equal(stops, 0, "too soon after it appeared");
    clock += 2_000; await render(false); // the turn ended: Stop turn left, Stop audio slid into its slot
    clock += 200; await act(async () => button().click());
    assert.equal(stops, 0, "too soon after it moved");
    clock += 1_500; await act(async () => button().click());
    assert.equal(stops, 1, "a deliberate press stops audio");
  } finally {
    await act(async () => root.unmount());
    host.remove();
    now.mock.restore();
  }
});
