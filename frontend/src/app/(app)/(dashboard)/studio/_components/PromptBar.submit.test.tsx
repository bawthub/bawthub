import assert from "node:assert/strict";
import test from "node:test";
import React, { act, useState } from "react";
import { Window } from "happy-dom";

const window = new Window({ url: "http://localhost/" });
Object.defineProperties(globalThis, {
  window: { configurable: true, value: window },
  document: { configurable: true, value: window.document },
  navigator: { configurable: true, value: window.navigator },
  HTMLElement: { configurable: true, value: window.HTMLElement },
  requestAnimationFrame: { configurable: true, value: window.requestAnimationFrame.bind(window) },
  IS_REACT_ACT_ENVIRONMENT: { configurable: true, value: true },
});

type Submit = (prompt: string, image?: string, original?: string) => Promise<boolean>;

async function mountComposer(onSubmit: Submit) {
  const { createRoot } = await import("react-dom/client");
  const { default: PromptBar } = await import("./PromptBar");
  const originals: Array<string | null> = [];
  function Harness() {
    const [draft, setDraft] = useState("an expanded prompt");
    return (
      <PromptBar mode="video" onSubmit={onSubmit} draft={draft} onDraftChange={setDraft}
        initialOriginal="a cat" onOriginalChange={(value) => originals.push(value)}
        imageInput={false} provider="local-video" providerOptions={[{ value: "local-video", label: "Local" }]}
        onProviderChange={() => {}} aspectRatio="9:16" onAspectRatioChange={() => {}}
        duration={5} onDurationChange={() => {}} resolution="480p" onResolutionChange={() => {}} />
    );
  }
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  await act(async () => root.render(<Harness />));
  const textarea = () => host.querySelector<HTMLTextAreaElement>("textarea");
  const send = host.querySelector<HTMLButtonElement>('[aria-label="Generate video"]');
  assert.ok(send);
  return { textarea, send, originals, unmount: () => act(async () => root.unmount()) };
}

test("a rejected submission keeps the prompt and its expansion original", async () => {
  const calls: Array<[string, string | undefined]> = [];
  const ui = await mountComposer(async (prompt, _image, original) => { calls.push([prompt, original]); return false; });
  await act(async () => ui.send.click());
  assert.deepEqual(calls, [["an expanded prompt", "a cat"]]);
  assert.equal(ui.textarea()?.value, "an expanded prompt");
  assert.equal(ui.originals.at(-1), "a cat");
  await act(async () => ui.send.click());
  assert.deepEqual(calls[1], ["an expanded prompt", "a cat"], "retry resubmits the same original");
  await ui.unmount();
});

test("the composer clears only after the submission is accepted", async () => {
  let accept!: (ok: boolean) => void;
  const ui = await mountComposer(() => new Promise<boolean>((resolve) => { accept = resolve; }));
  await act(async () => ui.send.click());
  assert.equal(ui.textarea()?.value, "an expanded prompt", "still there while pending");
  await act(async () => accept(true));
  assert.equal(ui.textarea()?.value, "");
  assert.equal(ui.originals.at(-1), null);
  await ui.unmount();
});

test("accepting an earlier submission never erases a newer seed supplied while pending", async () => {
  const { createRoot } = await import("react-dom/client");
  const { default: PromptBar } = await import("./PromptBar");
  let accept!: (ok: boolean) => void;
  let replaceSeed!: (seed: { text: string; id: number }) => void;
  function Harness() {
    const [draft, setDraft] = useState("submitted A");
    const [seed, setSeed] = useState<{ text: string; id: number } | null>(null);
    replaceSeed = setSeed;
    return (
      <PromptBar mode="video" onSubmit={() => new Promise<boolean>((resolve) => { accept = resolve; })}
        draft={draft} onDraftChange={setDraft} seed={seed}
        imageInput={false} provider="local-video" providerOptions={[{ value: "local-video", label: "Local" }]}
        onProviderChange={() => {}} aspectRatio="9:16" onAspectRatioChange={() => {}}
        duration={5} onDurationChange={() => {}} resolution="480p" onResolutionChange={() => {}} />
    );
  }
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  await act(async () => root.render(<Harness />));
  await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="Generate video"]')!.click());
  await act(async () => replaceSeed({ text: "replacement B", id: 1 }));
  assert.equal(host.querySelector("textarea")?.value, "replacement B");
  await act(async () => accept(true));
  assert.equal(host.querySelector("textarea")?.value, "replacement B", "A's acceptance must not clear B");
  await act(async () => root.unmount());
});
