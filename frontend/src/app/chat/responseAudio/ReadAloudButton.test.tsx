import assert from "node:assert/strict";
import { after, test } from "node:test";
import React, { act } from "react";
import { Window } from "happy-dom";
import { createRoot } from "react-dom/client";
import type { ManualSpeak } from "../useManualSpeak";

const win = new Window({ url: "http://localhost/chat" });
Object.defineProperties(globalThis, {
  window: { configurable: true, value: win },
  document: { configurable: true, value: win.document },
  navigator: { configurable: true, value: win.navigator },
  IS_REACT_ACT_ENVIRONMENT: { configurable: true, value: true },
});
after(() => win.happyDOM.abort());

test("the speaker is Pause and Continue while its reply is read, and gives way to a new read at the end", async () => {
  const { ManualSpeakContext } = await import("../useManualSpeak");
  const { ReadAloudButton, useReadingLeft } = await import("./ReadAloudButton");
  const { useReplyProgress } = await import("./replyReader");
  const { captureLiveFrame, endBubbleSpeech, resetResponseAudioForTests, startBubbleSpeech } = await import("./responseAudioStore");
  const spoken: string[] = [];
  const idle: ManualSpeak = { speak: (id) => { spoken.push(id); }, stop: () => { spoken.push("stop"); }, speakingId: null, loadingId: null, errorId: null, available: true };
  const message = { id: "a1", role: "assistant" as const, content: "Done", replyToMessageId: "p1" };
  let left: number | null = null;
  function Row() { left = useReadingLeft(message); return <ReadAloudButton message={message} bot="nova" />; }
  const host = document.createElement("div");
  const root = createRoot(host as unknown as Element);
  const show = (ctx = idle) => act(async () => root.render(<ManualSpeakContext.Provider value={ctx}><Row /></ManualSpeakContext.Provider>));
  const button = () => host.querySelector("button")!;
  const label = () => button().getAttribute("aria-label");

  await show();
  assert.equal(label(), "Read aloud");
  const first = button();
  await act(async () => first.click());
  assert.deepEqual(spoken, ["a1"]);
  await show({ ...idle, loadingId: "live-reply:p1" });
  assert.equal(label(), "Loading voice…", "a read started before the reply was saved");
  await act(async () => button().click());
  assert.equal(spoken.at(-1), "stop");

  await act(async () => { startBubbleSpeech("a1"); captureLiveFrame(new Float32Array(1000), 1000); });
  await act(async () => useReplyProgress.setState({ id: "a1", share: 0.25, leftSec: 84 }));
  assert.equal(label(), "Pause");
  assert.equal(left, 84);
  assert.equal(host.querySelector("circle + circle")?.getAttribute("stroke-dasharray"), "25 100");
  await act(async () => button().click());
  assert.equal(label(), "Continue");
  await act(async () => button().click());
  assert.equal(label(), "Pause");
  assert.ok(button() === first, "one button throughout, so it keeps the keyboard");
  await act(async () => { endBubbleSpeech("a1"); });
  await show();
  assert.equal(label(), "Read aloud");
  assert.equal(left, null);
  resetResponseAudioForTests();
  act(() => root.unmount());
});

test("a line BawtHub wrote keeps the speaker's place but never plays in the bot's voice", async () => {
  const { ManualSpeakContext } = await import("../useManualSpeak");
  const { ReadAloudButton } = await import("./ReadAloudButton");
  const { BAWTHUB_AUTHOR } = await import("../messageAuthor");
  const spoken: string[] = [];
  const speak = (available: boolean): ManualSpeak => ({ speak: (id) => { spoken.push(id); }, stop: () => {}, speakingId: null, loadingId: null, errorId: null, available });
  const message = { id: "a2", role: "assistant" as const, content: "⚠️ **Turn failed**", author: BAWTHUB_AUTHOR };
  const host = document.createElement("div");
  const root = createRoot(host as unknown as Element);
  const show = (available: boolean) => act(async () => root.render(
    <ManualSpeakContext.Provider value={speak(available)}><ReadAloudButton message={message} bot="nova" /></ManualSpeakContext.Provider>));

  await show(true);
  const button = host.querySelector("button")!;
  assert.equal(button.getAttribute("aria-label"), "Read aloud unavailable for BawtHub notices");
  assert.equal(button.disabled, true);
  await act(async () => button.click());
  assert.deepEqual(spoken, []);
  await show(false);
  assert.ok(!host.querySelector("button"), "no place kept where a reply has no speaker");
  act(() => root.unmount());
});
