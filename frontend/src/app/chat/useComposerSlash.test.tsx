import assert from "node:assert/strict";
import test, { after, before } from "node:test";
import React, { act, useRef, useState, type KeyboardEvent } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { Window } from "happy-dom";
import { testChat } from "../appActions/testChat";

const window = new Window({ url: "http://localhost/chat" });
Object.defineProperties(globalThis, {
  window: { configurable: true, value: window },
  document: { configurable: true, value: window.document },
  navigator: { configurable: true, value: window.navigator },
  localStorage: { configurable: true, value: window.localStorage },
  HTMLElement: { configurable: true, value: window.HTMLElement },
  Element: { configurable: true, value: window.Element },
  Node: { configurable: true, value: window.Node },
  requestAnimationFrame: { configurable: true, value: window.requestAnimationFrame.bind(window) },
  fetch: { configurable: true, value: async () => new Response("[]", { status: 503 }) },
  IS_REACT_ACT_ENVIRONMENT: { configurable: true, value: true },
});
after(() => window.close());

let createRoot: typeof import("react-dom/client").createRoot;
let useChatUiStore: typeof import("./useChatUiStore").useChatUiStore;
let useComposerSlash: typeof import("./useComposerSlash").useComposerSlash;
before(async () => {
  ({ createRoot } = await import("react-dom/client"));
  ({ useChatUiStore } = await import("./useChatUiStore"));
  ({ useComposerSlash } = await import("./useComposerSlash"));
});

type Bar = ReturnType<typeof useComposerSlash> & { value: string; type: (v: string) => void; key: (key: string) => void };

async function mount(start: string, chat = testChat(), send: () => unknown = () => {}) {
  useChatUiStore.setState({ byBot: {} });
  useChatUiStore.getState().setDraft("scout", start);
  const bar = {} as Bar;
  const sent: string[] = [];
  let draft = start;
  function Host() {
    const [value, setValue] = useState(start);
    const textareaRef = useRef<HTMLTextAreaElement>(null);
    const setDraft = (next: string) => { draft = next; setValue(next); useChatUiStore.getState().setDraft("scout", next); };
    const slash = useComposerSlash({
      chat, draftKey: "scout", inputValue: value, setInputValue: setDraft, readDraft: () => draft, textareaRef,
      handleSend: (text) => { sent.push(text ?? value); return send(); }, dmActive: false,
    });
    Object.assign(bar, slash, {
      value,
      type: (v: string) => { setDraft(v); slash.onDraftEdited(); },
      key: (key: string) => slash.handleKeyDown({ key, preventDefault() {} } as KeyboardEvent),
    });
    return <textarea ref={textareaRef} value={value} readOnly />;
  }
  const root = createRoot(document.body.appendChild(document.createElement("div")));
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  await act(async () => root.render(<QueryClientProvider client={client}><Host /></QueryClientProvider>));
  return { bar, sent, chat, close: async () => { await act(async () => root.unmount()); client.clear(); } };
}
const settle = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 5)); });

test("the slash button always opens the list over a message, and dismissing it gives the message back", async () => {
  const { bar, close } = await mount("half typed");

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

  await close();
});

test("a command that can't run now is dimmed with its reason, keeps the draft and never goes to the bot", async () => {
  const { bar, sent, chat, close } = await mount("/call", testChat({ callUnavailable: "End the side chat before starting a call." }));
  assert.equal(bar.rows[0].reason, "End the side chat before starting a call.");
  await act(async () => bar.key("Enter"));
  assert.equal(bar.value, "/call");
  assert.equal(bar.visible, true);
  // Send after Escape: still not a message.
  await act(async () => bar.closeMenu());
  assert.equal(bar.submitRow?.cmd.trigger, "call");
  await act(async () => { bar.runSlashCommand(bar.submitRow!); });
  assert.deepEqual([sent, chat.calls], [[], []]);
  await close();
});

test("/model lists the models, filters as you type and switches on Enter", async () => {
  const { bar, sent, chat, close } = await mount("/mod");
  await act(async () => bar.key("Enter"));
  await settle();
  assert.equal(bar.value, "/model ");
  assert.equal(bar.visible, true);
  assert.deepEqual(bar.rows.map((row) => [row.choice?.label, !!row.choice?.current, !!row.reason]), [["Sonnet 5", true, false], ["Opus 5", false, false], ["Local", false, true]]);

  await act(async () => bar.type("/model nothing"));
  await act(async () => bar.key("Enter"));
  assert.match(bar.rows[0].reason!, /Nothing matches/);
  assert.equal(bar.value, "/model nothing");

  await act(async () => bar.type("/model local"));
  await act(async () => bar.key("Enter"));
  assert.equal(bar.value, "/model local");

  // Dismissed, Send opens the list again instead of sending the words.
  await act(async () => bar.type("/model opus\nhalf typed"));
  await act(async () => bar.closeMenu());
  await act(async () => { bar.runSlashCommand(bar.submitRow!); });
  assert.equal(bar.visible, true);
  await act(async () => bar.key("Enter"));
  assert.equal(bar.value, "half typed");
  assert.deepEqual([sent, chat.calls], [[], ["model 2"]]);
  await close();
});

test("a choice command with nothing to choose says why", async () => {
  const { bar, sent, close } = await mount("/effort ");
  await settle();
  assert.equal(bar.rows[0].reason, "The model in use has no effort levels.");
  await act(async () => bar.key("Enter"));
  assert.deepEqual([bar.value, sent], ["/effort ", []]);
  await close();
});

test("a side chat that didn't start gives the question back", async () => {
  const { bar, close } = await mount("/side why is it slow", testChat({ startSide: async () => false }));
  await act(async () => bar.key("Enter"));
  await settle();
  assert.equal(bar.value, "/side why is it slow");
  await close();
});

test("a refused /compact gives its words back", async () => {
  const { bar, close } = await mount("/compact the API notes", testChat({ send: async () => false }));
  await act(async () => bar.key("Enter"));
  await settle();
  assert.equal(bar.value, "/compact the API notes");
  await close();
});

test("a refused prompt command gives its words back", async () => {
  const { bar, sent, close } = await mount("/tail", testChat(), () => false);
  await act(async () => bar.key("Enter"));
  await settle();
  assert.deepEqual([sent, bar.value], [["self tail"], "/tail"]);
  await close();
});

test("an action's name with a message under it runs the action and keeps the message", async () => {
  const { bar, sent, chat, close } = await mount("/wakeups\nhalf typed");
  await act(async () => bar.closeMenu());
  await act(async () => { bar.runSlashCommand(bar.submitRow!); });
  assert.deepEqual([sent, chat.calls, bar.value], [[], ["open wakeups"], "half typed"]);
  await close();
});

// The slash button over a message, then a name typed at the caret, in part or in full.
for (const [name, ran] of [["sid", "side "], ["side", "side "], ["compact", "send /compact"], ["limits", ""]] as const) {
  for (const how of ["Enter", "tap"] as const) {
    test(`/${name} over a message leaves the message alone (${how})`, async () => {
      const said: string[] = [];
      const { bar, sent, close } = await mount("Unfinished notes\nmore", testChat({
        startSide: async (words?: string) => { said.push(`side ${words ?? ""}`); return true; },
        send: async (text: string) => { said.push(`send ${text}`); return true; },
      }));
      await act(async () => bar.toggleSlashMenu());
      await act(async () => bar.type(`/${name} Unfinished notes\nmore`));
      await act(async () => { if (how === "Enter") bar.key("Enter"); else bar.insertSlash(bar.rows[0]); });
      await settle();
      assert.equal(bar.value, "Unfinished notes\nmore");
      assert.deepEqual([sent, said], [[], ran ? [ran] : []]);
      await close();
    });
  }
}

test("words typed between the name and the message go with the command; a dismissed list changes nothing", async () => {
  const said: string[] = [];
  let starts = false;
  const { bar, close } = await mount("notes", testChat({ startSide: async (words?: string) => { said.push(words ?? ""); return starts; } }));
  await act(async () => bar.toggleSlashMenu());
  await act(async () => bar.type("/side why is it slow notes"));
  await act(async () => bar.closeMenu());
  await act(async () => { bar.runSlashCommand(bar.submitRow!); });
  await settle();
  // Refused: all of it is back, and the message is still not an argument.
  assert.equal(bar.value, "/side why is it slow notes");
  starts = true;
  await act(async () => { bar.runSlashCommand(bar.submitRow!); });
  await settle();
  assert.deepEqual([bar.value, said], ["notes", ["why is it slow", "why is it slow"]]);
  await close();
});

test("/model over a message keeps it while choosing, picking and cancelling", async () => {
  const { bar, chat, close } = await mount("notes");
  await act(async () => bar.toggleSlashMenu());
  await act(async () => bar.type("/model notes"));
  await act(async () => bar.key("Enter"));
  await settle();
  assert.equal(bar.value, "/model \nnotes");
  await act(async () => bar.closeMenu());
  assert.equal(bar.value, "/model \nnotes");
  await act(async () => bar.type("/model opus\nnotes"));
  await settle();
  await act(async () => bar.key("Enter"));
  assert.deepEqual([bar.value, chat.calls], ["notes", ["model 2"]]);
  await close();
});
