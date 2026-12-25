/** TASK-4056: a new build waits for speech that is playing or queued, then loads. */
import assert from "node:assert/strict";
import test, { mock } from "node:test";
import React, { act } from "react";
import { Window } from "happy-dom";

const win = new Window({ url: "http://localhost/" });
win.document.head.innerHTML = '<meta name="build-id" content="old">';
let reloads = 0;
Object.defineProperty(win.location, "reload", { configurable: true, value: () => { reloads += 1; } });
for (const [key, value] of Object.entries({
  window: win, document: win.document, navigator: win.navigator, sessionStorage: win.sessionStorage, localStorage: win.localStorage, IS_REACT_ACT_ENVIRONMENT: true,
  fetch: async () => new Response(JSON.stringify({ buildId: "new" })),
})) Object.defineProperty(globalThis, key, { configurable: true, value });
mock.module("@/app/chat/stream/appResync", { namedExports: { onAppResync: () => () => {} } });

test("the reload waits until nothing is playing or queued", async () => {
  const { checkForNewBuild, useVersionGate } = await import("./useVersionGate");
  const speech = await import("../app/nativeShell/speechActivity");
  const { createRoot } = await import("react-dom/client");
  function Gate() { useVersionGate(); return null; }
  const root = createRoot(document.createElement("div"));
  await act(async () => root.render(<Gate />));
  const settle = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 5)); });

  speech.reportSpeechPlaying("reply", true);
  assert.equal(await checkForNewBuild(), false);
  speech.reportSpeechWaiting(true);
  speech.reportSpeechPlaying("reply", false);
  await settle();
  assert.equal(await checkForNewBuild(), false, "a queued reply holds it too");
  assert.equal(reloads, 0);
  speech.reportSpeechWaiting(false);
  await settle();
  assert.equal(reloads, 1, "reloads by itself once speech ends");
  await act(async () => root.unmount());
});
