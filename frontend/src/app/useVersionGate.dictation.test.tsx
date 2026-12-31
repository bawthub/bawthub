/** TASK-5039: a new build waits for a dictation, and the message it was sent with, then loads. */
import assert from "node:assert/strict";
import test, { mock } from "node:test";
import React, { act } from "react";
import { Window } from "happy-dom";

const win = new Window({ url: "http://localhost/" });
win.document.head.innerHTML = '<meta name="build-id" content="old">';
let reloads = 0;
let deployed = "new";
Object.defineProperty(win.location, "reload", { configurable: true, value: () => { reloads += 1; } });
for (const [key, value] of Object.entries({
  window: win, document: win.document, navigator: win.navigator, sessionStorage: win.sessionStorage, localStorage: win.localStorage, IS_REACT_ACT_ENVIRONMENT: true,
  fetch: async () => new Response(JSON.stringify({ buildId: deployed })),
})) Object.defineProperty(globalThis, key, { configurable: true, value });
mock.module("@/lib/appResync", { namedExports: { onAppResync: () => () => {} } });

test("the reload waits for dictation, then for its message to go out", async (t) => {
  const { checkForNewBuild, useVersionGate } = await import("./useVersionGate");
  const { beginDictation } = await import("./dictation/dictationActivity");
  const { acquireComposerSubmit, trackOutgoingSend } = await import("@/lib/composerSubmitGate");
  const { createRoot } = await import("react-dom/client");
  t.mock.timers.enable({ apis: ["setTimeout"] });
  function Gate() { useVersionGate(); return null; }
  const root = createRoot(document.createElement("div"));
  await act(async () => root.render(<Gate />));
  const pass = async (ms: number) => {
    t.mock.timers.tick(ms);
    for (let i = 0; i < 5; i++) await new Promise((resolve) => setImmediate(resolve));
  };

  const first = beginDictation();
  const second = beginDictation(); // the other pane of a split screen
  await pass(10_000);
  assert.equal(await checkForNewBuild(), false);
  first();
  first();
  await pass(10_000);
  assert.equal(reloads, 0, "the other dictation still holds it");

  second();
  await pass(1_000);
  assert.equal(reloads, 0, "a send that ended it gets time to leave");
  const again = beginDictation();
  await pass(10_000);
  assert.equal(reloads, 0, "a new dictation holds it again");

  again();
  const sent = acquireComposerSubmit("bot")!;
  await pass(10_000);
  assert.equal(reloads, 0, "a slow send holds it");
  let answer!: () => void;
  trackOutgoingSend(new Promise<void>((resolve) => { answer = resolve; }));
  sent();
  await pass(10_000);
  assert.equal(await checkForNewBuild(), false);
  assert.equal(reloads, 0, "the composer is free, but the server hasn't answered yet");
  answer();
  await pass(0);
  await pass(1_000);
  assert.equal(await checkForNewBuild(), false, "a reconnect doesn't skip the wait");
  assert.equal(reloads, 0);
  await pass(2_000);
  assert.equal(reloads, 1, "then the new build loads by itself");

  deployed = "old";
  beginDictation()();
  await pass(10_000);
  assert.equal(reloads, 1, "no new build, no reload");
  await act(async () => root.unmount());
});
