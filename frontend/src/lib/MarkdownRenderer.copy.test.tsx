import assert from "node:assert/strict";
import test from "node:test";
import React, { act } from "react";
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

test("code copy button shows no 'copied' check when nothing was copied", async () => {
  // Plain HTTP: no async clipboard, and execCommand("copy") reports failure.
  Object.defineProperty(window.navigator, "clipboard", { configurable: true, value: undefined });
  (document as unknown as { execCommand: () => boolean }).execCommand = () => false;
  const errors = console.error;
  console.error = () => {};
  try {
    const { createRoot } = await import("react-dom/client");
    const { RichMarkdown } = await import("./MarkdownRenderer");
    const host = document.createElement("div");
    document.body.append(host);
    const root = createRoot(host);
    await act(async () => root.render(<RichMarkdown content={"```ts\nconst n = 1;\n```"} />));
    const button = host.querySelector<HTMLButtonElement>('[aria-label="Copy code"]');
    assert.ok(button);
    await act(async () => button.click());
    assert.ok(host.querySelector(".text-emerald-400") === null, "no copied check shown");
    await act(async () => root.unmount());
  } finally {
    console.error = errors;
  }
});
