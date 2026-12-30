import assert from "node:assert/strict";
import test, { after, before } from "node:test";
import React, { act, useRef, useState } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { Window } from "happy-dom";

const window = new Window({ url: "http://localhost/chat" });
Object.defineProperties(globalThis, {
  window: { configurable: true, value: window },
  document: { configurable: true, value: window.document },
  navigator: { configurable: true, value: window.navigator },
  HTMLElement: { configurable: true, value: window.HTMLElement },
  Element: { configurable: true, value: window.Element },
  Node: { configurable: true, value: window.Node },
  requestAnimationFrame: { configurable: true, value: window.requestAnimationFrame.bind(window) },
  fetch: { configurable: true, value: async () => new Response("[]", { status: 503 }) },
  IS_REACT_ACT_ENVIRONMENT: { configurable: true, value: true },
});
after(() => window.close());

let createRoot: typeof import("react-dom/client").createRoot;
let useComposerSlash: typeof import("./useComposerSlash").useComposerSlash;
before(async () => {
  ({ createRoot } = await import("react-dom/client"));
  ({ useComposerSlash } = await import("./useComposerSlash"));
});

test("the slash button always opens the list over a message, and dismissing it gives the message back", async () => {
  let bar!: ReturnType<typeof useComposerSlash> & { value: string; type: (v: string) => void };
  function Bar() {
    const [value, setValue] = useState("half typed");
    const textareaRef = useRef<HTMLTextAreaElement>(null);
    const slash = useComposerSlash({ inputValue: value, setInputValue: setValue, textareaRef, handleSend: () => {}, dmActive: false });
    bar = { ...slash, value, type: (v) => { setValue(v); slash.onDraftEdited(); } };
    return <textarea ref={textareaRef} value={value} readOnly />;
  }
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  await act(async () => root.render(<QueryClientProvider client={client}><Bar /></QueryClientProvider>));

  await act(async () => bar.toggleSlashMenu());
  assert.equal(bar.visible, true);
  assert.equal(bar.value, "/ half typed");
  await act(async () => bar.closeMenu());
  assert.equal(bar.visible, false);
  assert.equal(bar.value, "half typed");

  // Narrowed, then dismissed: the button opens the list again.
  await act(async () => bar.toggleSlashMenu());
  await act(async () => bar.type("/lim half typed"));
  await act(async () => bar.closeMenu());
  assert.equal(bar.value, "/lim half typed");
  await act(async () => bar.toggleSlashMenu());
  assert.equal(bar.visible, true);

  // The same for a draft another chat left behind.
  await act(async () => { bar.closeMenu(); bar.type("/ half typed"); });
  await act(async () => bar.closeMenu());
  await act(async () => bar.toggleSlashMenu());
  assert.equal(bar.visible, true);

  await act(async () => root.unmount());
  client.clear();
});
