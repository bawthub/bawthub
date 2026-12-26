import assert from "node:assert/strict";
import { after, afterEach, before, test } from "node:test";
import React, { act } from "react";
import { Window } from "happy-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { BOTS_QUERY_KEY } from "@/lib/useBots";
import "./testLocalStorage";
import { useVoiceCallControls } from "../voiceCallControls";
import { derivePalette } from "./botColors";
import { normalizeMessageAuthor } from "./messageAuthor";
import { queuedEditKey, registerQueuedEditSender, useQueuedEdit, useQueuedEdits, type QueuedEdit } from "./queuedEdit";

const win = new Window({ url: "http://localhost/" });
const g = globalThis as Record<string, unknown>;
for (const k of ["window", "document", "HTMLElement", "Node", "Text"]) g[k] = k === "window" ? win : (win as unknown as Record<string, unknown>)[k];
g.IS_REACT_ACT_ENVIRONMENT = true;

let QueuedMessageEditor: typeof import("./QueuedMessageEditor").QueuedMessageEditor;
let createRoot: typeof import("react-dom/client").createRoot;
before(async () => {
  ({ QueuedMessageEditor } = await import("./QueuedMessageEditor"));
  ({ createRoot } = await import("react-dom/client"));
});
after(() => win.close());

const BOT = "sample-bot";
const USER = "sample-user";
const KEY = queuedEditKey(BOT, USER);
const client = new QueryClient();
client.setQueryData(BOTS_QUERY_KEY, []);
const author = normalizeMessageAuthor({ entityType: "user", entityId: USER, status: "canonical", displayName: "Viewer", color: "#38bdf8" });
const base: QueuedEdit = {
  messageId: "m1", botId: BOT, userId: USER, sessionId: null, original: "buy milk", text: "buy milk", attachments: [],
  place: { kind: "steer", turnId: "t1" }, phase: "editing",
};
let sent: string[] = [];
let unmount = async () => {};
afterEach(async () => { await unmount(); useQueuedEdits.setState({ edits: {} }); useVoiceCallControls.setState({ controls: null }); });

function Shown() {
  const edit = useQueuedEdit(BOT, USER);
  return edit ? <QueuedMessageEditor edit={edit} author={author} palette={derivePalette("#38bdf8")} isOutgoing /> : null;
}
async function open(over: Partial<QueuedEdit> = {}) {
  sent = [];
  registerQueuedEditSender(BOT, async (text) => void sent.push(text));
  useQueuedEdits.setState({ edits: { [KEY]: { ...base, ...over } } });
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  await act(async () => root.render(<QueryClientProvider client={client}><Shown /></QueryClientProvider>));
  unmount = async () => { await act(async () => root.unmount()); host.remove(); };
  return {
    host,
    box: () => host.querySelector("textarea")!,
    status: () => host.querySelector('[role="status"]')?.textContent ?? "",
    button: (name: string) => [...host.querySelectorAll("button")].find((b) => b.textContent === name)!,
    key: (key: string, more = {}) => act(async () => { host.querySelector("textarea")!.dispatchEvent(new win.KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...more }) as never); }),
  };
}

test("typed: the box opens with the message and the cursor in it, and Send sends it once", async () => {
  const ui = await open();
  assert.equal(ui.box().value, "buy milk");
  assert.ok(document.activeElement === ui.box());
  await act(async () => useQueuedEdits.getState().patch(KEY, { text: "buy oat milk" }));
  await act(async () => ui.button("Send").click());
  assert.deepEqual(sent, ["buy oat milk"]);
  assert.ok(!ui.host.querySelector("textarea"));
});

test("Enter sends, Shift+Enter does not, Escape puts the original back", async () => {
  let ui = await open({ text: "buy oat milk" });
  await ui.key("Enter", { shiftKey: true });
  assert.deepEqual(sent, []);
  await ui.key("Enter");
  assert.deepEqual(sent, ["buy oat milk"]);
  await unmount();
  ui = await open({ text: "buy oat milk" });
  await ui.key("Escape");
  assert.deepEqual(sent, ["buy milk"]);
});

test("in a call the keyboard stays down and the hint says how to finish by voice", async () => {
  useVoiceCallControls.setState({ callThread: null, controls: { inCall: true, callBot: BOT } as never });
  const { useAppStore } = await import("@/lib/useAppStore");
  useAppStore.setState({ selectedUser: USER });
  const ui = await open();
  assert.ok(document.activeElement !== ui.box());
  assert.match(ui.status(), /send it/);
});

test("an empty message cannot be sent; one that may have arrived says so", async () => {
  let ui = await open({ text: "  " });
  assert.equal(ui.button("Send").disabled, true);
  await unmount();
  ui = await open({ unsure: true });
  assert.match(ui.status(), /may already have been sent/);
  await unmount();
  ui = await open({ original: "" });
  assert.ok(ui.button("Don't send"));
});
